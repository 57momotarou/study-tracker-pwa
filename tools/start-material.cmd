@echo off
cd /d "%~dp0"
py -3 create_material.py
if errorlevel 1 pause
