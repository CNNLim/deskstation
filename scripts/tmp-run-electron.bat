@echo off
set ELECTRON_RUN_AS_NODE=
set ELECTRON_ENABLE_LOGGING=1
"C:\Users\<用户名>\Desktop\桌面管理工作站 V1.0\node_modules\electron\dist\electron.exe" "C:\Users\<用户名>\AppData\Local\Temp\electron-self-test" "C:\Users\<用户名>\AppData\Local\Temp\electron-self-test\result.txt" --enable-logging=stderr --v=1 > "C:\Users\<用户名>\AppData\Local\Temp\electron-self-test\out4.log" 2> "C:\Users\<用户名>\AppData\Local\Temp\electron-self-test\err4.log"
echo EXITCODE=%ERRORLEVEL%
