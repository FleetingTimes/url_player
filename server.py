#!/usr/bin/env python3
# 简易静态服务器 + 代理/解析端点
# - 提供站点静态文件服务（index.html、app.js、styles.css）
# - /proxy?url=<remote>：为前端提供跨域代理，自动设置 Referer/UA，并对 m3u8 进行相对路径重写
# - /extract?url=<page>：抓取页面并提取首个 .m3u8 地址，返回 JSON

import sys
import json
import re
import base64
from http.server import HTTPServer, SimpleHTTPRequestHandler
import time
from urllib.parse import urlparse, parse_qs, urljoin, quote, unquote
from urllib.request import Request, urlopen
from sites.javxx import extract as javxx_extract
import argparse


ALLOWED_SCHEMES = {"http", "https"}
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/120.0.0.0 Safari/537.36"
)

# 可选的基础前缀（用于部署到子路径），形如 "/player" 或 空字符串
BASE_PATH = ""

# 提取结果缓存（LRU+TTL 简化版）：减少重复解析同一页面的耗时
EXTRACT_CACHE_MAX = 256
EXTRACT_CACHE_TTL = 180  # 秒
EXTRACT_CACHE = {}  # { url: (timestamp, result) }

def cache_get(url: str):
    ent = EXTRACT_CACHE.get(url)
    if not ent:
        return None
    ts, data = ent
    if (time.time() - ts) > EXTRACT_CACHE_TTL:
        try:
            del EXTRACT_CACHE[url]
        except Exception:
            pass
        return None
    return data

def cache_set(url: str, result: dict):
    try:
        EXTRACT_CACHE[url] = (time.time(), result)
        if len(EXTRACT_CACHE) > EXTRACT_CACHE_MAX:
            # 简单移除最早条目
            oldest_key = min(EXTRACT_CACHE.items(), key=lambda kv: kv[1][0])[0]
            EXTRACT_CACHE.pop(oldest_key, None)
    except Exception:
        pass


def rewrite_m3u8(base_url: str, text: str) -> str:
    lines = []
    for line in text.splitlines():
        s = line.strip()
        if not s:
            lines.append(s)
            continue
        if s.startswith("#EXT-X-KEY"):
            # 重写 KEY 的 URI="..."
            # 例如：#EXT-X-KEY:METHOD=AES-128,URI="/keys/k.key"
            # 将 URI 的相对路径改为绝对，并通过代理访问
            # 简单处理：查找 URI="..." 子串
            try:
                prefix, uri_part = s.split("URI=", 1)
                quote_char = '"' if '"' in uri_part else ''
                if quote_char:
                    uri_value = uri_part.split('"')[1]
                else:
                    uri_value = uri_part.split(",")[0]
                absolute = uri_value
                if not absolute.startswith("http"):
                    absolute = urljoin(base_url, absolute)
                proxied = f"/proxy?url={quote(absolute)}"
                if quote_char:
                    new_line = f"{prefix}URI=\"{proxied}\""
                    # 保留其他参数
                    tail = uri_part.split('"', 2)
                    if len(tail) == 3:
                        new_line += tail[2]
                else:
                    new_line = f"{prefix}URI={proxied}"
                lines.append(new_line)
            except Exception:
                lines.append(s)
            continue
        if s.startswith("#"):
            lines.append(s)
            continue
        # 资源行：分片或子播放列表
        target = s
        if not target.startswith("http"):
            target = urljoin(base_url, target)
        lines.append(f"/proxy?url={quote(target)}")
    return "\n".join(lines)


def fetch_remote(url: str, timeout: float = 10.0) -> (bytes, str):
    parsed = urlparse(url)
    if parsed.scheme not in ALLOWED_SCHEMES:
        raise ValueError("scheme not allowed")
    referer = f"{parsed.scheme}://{parsed.netloc}"
    req = Request(url, headers={
        "User-Agent": UA,
        "Accept": "*/*",
        "Referer": referer,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Connection": "keep-alive",
    })
    with urlopen(req, timeout=timeout) as resp:
        content = resp.read()
        ctype = resp.headers.get("Content-Type", "application/octet-stream")
        return content, ctype

def dynamic_extract_playwright(page_url: str):
    try:
        from playwright.sync_api import sync_playwright
    except Exception:
        return None
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(user_agent=UA)
            page = context.new_page()
            found = {"hls": None, "dash": None, "file": None}

            def handle_resp(resp):
                u = resp.url or ""
                ul = u.lower()
                if not ul:
                    return
                if found["hls"] or found["dash"] or found["file"]:
                    return
                if ".m3u8" in ul:
                    found["hls"] = u
                elif ".mpd" in ul:
                    found["dash"] = u
                elif ul.endswith(".mp4"):
                    found["file"] = u

            page.on("response", handle_resp)
            page.goto(page_url, wait_until="domcontentloaded")
            page.wait_for_timeout(8000)
            try:
                browser.close()
            except Exception:
                pass
            if found["hls"]:
                return {"kind": "hls", "url": found["hls"]}
            if found["dash"]:
                return {"kind": "dash", "url": found["dash"]}
            if found["file"]:
                return {"kind": "file", "url": found["file"], "mime": "video/mp4"}
            return None
    except Exception:
        return None


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # 允许跨域，便于前端 fetch
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,OPTIONS")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        # 支持无前缀与带前缀两种路由
        proxy_paths = {"/proxy", f"{BASE_PATH}/proxy" if BASE_PATH else "/proxy"}
        extract_paths = {"/extract", f"{BASE_PATH}/extract" if BASE_PATH else "/extract"}
        site_javxx_paths = {"/site/javxx/extract", f"{BASE_PATH}/site/javxx/extract" if BASE_PATH else "/site/javxx/extract"}
        dyn_extract_paths = {"/dyn_extract", f"{BASE_PATH}/dyn_extract" if BASE_PATH else "/dyn_extract"}

        if parsed.path in proxy_paths:
            return self.handle_proxy(parsed)
        if parsed.path in extract_paths:
            return self.handle_extract(parsed)
        if parsed.path in site_javxx_paths:
            return self.handle_javxx_extract(parsed)
        if parsed.path in dyn_extract_paths:
            return self.handle_dyn_extract(parsed)
        # 静态资源的前缀重写：当设置了 BASE_PATH，允许通过 BASE_PATH 访问静态文件
        if BASE_PATH and parsed.path.startswith(BASE_PATH + "/"):
            # 去除前缀后继续处理静态文件
            self.path = parsed.path[len(BASE_PATH):] or "/"
            return super().do_GET()
        return super().do_GET()

    def handle_proxy(self, parsed):
        qs = parse_qs(parsed.query)
        target = (qs.get("url") or [None])[0]
        if not target:
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "missing url"}).encode("utf-8"))
            return
        try:
            # 透传 Range 以支持分片/初始化获取（DASH/HLS）
            range_header = self.headers.get("Range")
            parsed_target = urlparse(target)
            referer = f"{parsed_target.scheme}://{parsed_target.netloc}"
            req = Request(target, headers={
                "User-Agent": UA,
                "Accept": "*/*",
                "Referer": referer,
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                "Connection": "keep-alive",
                **({"Range": range_header} if range_header else {}),
            })
            with urlopen(req, timeout=10.0) as resp:
                content = resp.read()
                ctype = resp.headers.get("Content-Type", "application/octet-stream")
                status = getattr(resp, "status", 200)
            # 针对 m3u8 进行重写
            is_m3u8 = ("application/vnd.apple.mpegurl" in ctype) or target.lower().endswith(".m3u8")
            if is_m3u8:
                text = content.decode("utf-8", errors="ignore")
                base = target.rsplit("/", 1)[0] + "/"
                rewritten = rewrite_m3u8(base, text)
                data = rewritten.encode("utf-8")
                ctype = "application/vnd.apple.mpegurl"
            else:
                data = content
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            # 可能的范围响应头透传
            cr = self.headers.get("Range")
            if cr:
                try:
                    # 若远端提供 Content-Range/Accept-Ranges，尽量透传（但此处无法直接读，已在上方读取为 data）
                    pass
                except Exception:
                    pass
            self.end_headers()
            self.wfile.write(data)
        except Exception as e:
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))

    def handle_extract(self, parsed):
        qs = parse_qs(parsed.query)
        page = (qs.get("url") or [None])[0]
        if not page:
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "missing url"}).encode("utf-8"))
            return
        try:
            cached = cache_get(page)
            if isinstance(cached, dict) and cached.get("kind"):
                result = cached
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(result).encode("utf-8"))
                return

            content, ctype = fetch_remote(page, timeout=8.0)
            html = content.decode("utf-8", errors="ignore")

            # 工具：从文本中寻找媒体 URL
            def find_media(text: str):
                abs_m3u8 = re.findall(r"https?://[^'\"\s>]+?\.m3u8", text, flags=re.IGNORECASE)
                abs_mpd  = re.findall(r"https?://[^'\"\s>]+?\.mpd", text, flags=re.IGNORECASE)
                abs_mp4  = re.findall(r"https?://[^'\"\s>]+?\.mp4", text, flags=re.IGNORECASE)
                rel_m3u8 = re.findall(r"['\"]([^'\"]]+?\.m3u8)['\"]", text, flags=re.IGNORECASE)
                rel_mpd  = re.findall(r"['\"]([^'\"]]+?\.mpd)['\"]", text, flags=re.IGNORECASE)
                rel_mp4  = re.findall(r"['\"]([^'\"]]+?\.mp4)['\"]", text, flags=re.IGNORECASE)
                return abs_m3u8, abs_mpd, abs_mp4, rel_m3u8, rel_mpd, rel_mp4

            # 扩展：识别百分号编码与 \uXXXX 转义后再搜
            def find_media_encoded(text: str):
                # 处理 \u002F 等转义
                normalized = text.replace("\\u002F", "/").replace("\\/", "/")
                # 查找百分号编码的绝对地址
                enc_m3u8 = re.findall(r"https?%3A%2F%2F[^'\"\s>]+?m3u8", normalized, flags=re.IGNORECASE)
                enc_mpd  = re.findall(r"https?%3A%2F%2F[^'\"\s>]+?mpd", normalized, flags=re.IGNORECASE)
                enc_mp4  = re.findall(r"https?%3A%2F%2F[^'\"\s>]+?mp4", normalized, flags=re.IGNORECASE)
                dec_m3u8 = [unquote(u) for u in enc_m3u8]
                dec_mpd  = [unquote(u) for u in enc_mpd]
                dec_mp4  = [unquote(u) for u in enc_mp4]
                return dec_m3u8, dec_mpd, dec_mp4

            def absolutize(cand: str) -> str:
                return cand if cand.startswith("http") else urljoin(page, cand)

            # 先在 HTML 中查找
            abs_m3u8, abs_mpd, abs_mp4, rel_m3u8, rel_mpd, rel_mp4 = find_media(html)
            result = {"kind": "unknown"}
            if abs_m3u8:
                result = {"kind": "hls", "url": abs_m3u8[0]}
            elif rel_m3u8:
                result = {"kind": "hls", "url": absolutize(rel_m3u8[0])}
            elif abs_mpd:
                result = {"kind": "dash", "url": abs_mpd[0]}
            elif rel_mpd:
                result = {"kind": "dash", "url": absolutize(rel_mpd[0])}
            elif abs_mp4:
                result = {"kind": "file", "url": abs_mp4[0], "mime": "video/mp4"}
            elif rel_mp4:
                result = {"kind": "file", "url": absolutize(rel_mp4[0]), "mime": "video/mp4"}

            # 若未找到，尝试解码后再次查找
            if result["kind"] == "unknown":
                dec_m3u8, dec_mpd, dec_mp4 = find_media_encoded(html)
                if dec_m3u8:
                    result = {"kind": "hls", "url": dec_m3u8[0]}
                elif dec_mpd:
                    result = {"kind": "dash", "url": dec_mpd[0]}
                elif dec_mp4:
                    result = {"kind": "file", "url": dec_mp4[0], "mime": "video/mp4"}

            # 若未找到，抓取外链脚本继续查找
            if result["kind"] == "unknown":
                # 提取 <script src="...">，最多抓取前 6 个
                script_srcs = re.findall(r"<script[^>]+src=['\"]([^'\"]+)['\"]", html, flags=re.IGNORECASE)
                checked = 0
                for src in script_srcs:
                    if checked >= 6:
                        break
                    checked += 1
                    try:
                        js_url = absolutize(src)
                        js_bytes, js_ctype = fetch_remote(js_url)
                        js_text = js_bytes.decode("utf-8", errors="ignore")
                        am3u8, ampd, amp4, rm3u8, rmpd, rmp4 = find_media(js_text)
                        if am3u8:
                            result = {"kind": "hls", "url": am3u8[0]}
                            break
                        if rm3u8:
                            result = {"kind": "hls", "url": absolutize(rm3u8[0])}
                            break
                        if ampd:
                            result = {"kind": "dash", "url": ampd[0]}
                            break
                        if rmpd:
                            result = {"kind": "dash", "url": absolutize(rmpd[0])}
                            break
                        if amp4:
                            result = {"kind": "file", "url": amp4[0], "mime": "video/mp4"}
                            break
                        if rmp4:
                            result = {"kind": "file", "url": absolutize(rmp4[0]), "mime": "video/mp4"}
                            break
                        # 百分号编码再次尝试
                        dec_m3u8, dec_mpd, dec_mp4 = find_media_encoded(js_text)
                        if dec_m3u8:
                            result = {"kind": "hls", "url": dec_m3u8[0]}
                            break
                        if dec_mpd:
                            result = {"kind": "dash", "url": dec_mpd[0]}
                            break
                        if dec_mp4:
                            result = {"kind": "file", "url": dec_mp4[0], "mime": "video/mp4"}
                            break
                    except Exception:
                        continue
            cache_set(page, result)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(result).encode("utf-8"))
        except Exception as e:
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))

    def handle_javxx_extract(self, parsed):
        qs = parse_qs(parsed.query)
        page = (qs.get("url") or [None])[0]
        if not page:
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "missing url"}).encode("utf-8"))
            return
        try:
            cached = cache_get(page)
            if isinstance(cached, dict) and cached.get("kind"):
                result = cached
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(result).encode("utf-8"))
                return

            content, _ = fetch_remote(page, timeout=8.0)
            html = content.decode("utf-8", errors="ignore")
            result = javxx_extract(page, fetch_remote, html)
            if not isinstance(result, dict) or not result.get("kind"):
                result = {"kind": "unknown"}
            cache_set(page, result)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(result).encode("utf-8"))
        except Exception as e:
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))

    def handle_dyn_extract(self, parsed):
        qs = parse_qs(parsed.query)
        page = (qs.get("url") or [None])[0]
        if not page:
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "missing url"}).encode("utf-8"))
            return
        try:
            result = dynamic_extract_playwright(page)
            if isinstance(result, dict) and result.get("kind") and result.get("url"):
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(result).encode("utf-8"))
            else:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"kind": "unknown"}).encode("utf-8"))
        except Exception as e:
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))



def main():
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--host", default="", help="监听地址，例如 0.0.0.0 或 127.0.0.1")
    parser.add_argument("--port", type=int, default=8000, help="监听端口")
    parser.add_argument("--base", default="", help="基础路径前缀，例如 /player 或 player")
    args = parser.parse_args()

    global BASE_PATH
    base = args.base.strip()
    if base and base != "/":
        if not base.startswith("/"):
            base = "/" + base
        BASE_PATH = base.rstrip("/")
    else:
        BASE_PATH = ""

    host = args.host
    port = args.port
    httpd = HTTPServer((host, port), Handler)
    shown_host = host or "localhost"
    base_hint = BASE_PATH or "/"
    print(f"Serving at http://{shown_host}:{port}{base_hint}/")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    httpd.server_close()


if __name__ == "__main__":
    main()