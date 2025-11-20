@echo off

:: 第一步：打开后端命令行窗口
echo 启动后端服务中...
start "后端命令行窗口" cmd /k "e: && cd Trea_WorkSpace\url_player\ && python server.py"


:: 第三步：自动打开浏览器访问指定地址
echo 正在打开浏览器访问 http://localhost:8000 ...
start "" http:///localhost:8000



echo 所有服务已启动！
pause


