@echo off
rem abap-config: the plugin command for the SAP systems (see bin/abap-config)
if "%~1"=="" (node "%~dp0..\server\dist\stdio.js" systems list) else (node "%~dp0..\server\dist\stdio.js" %*)
