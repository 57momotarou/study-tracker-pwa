@echo off
cd /d "%~dp0"
py -3 material_manager.py
if errorlevel 1 pause
