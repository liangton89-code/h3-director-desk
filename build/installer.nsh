# 桌面 / 开始菜单快捷方式统一指向启动器（启动器负责带 --no-sandbox 拉起主程序）
!macro customInstall
  CreateShortCut "$newDesktopLink" "$INSTDIR\H3启动器.exe" "" "$INSTDIR\H3启动器.exe" 0 "" "" "${APP_DESCRIPTION}"
  CreateShortCut "$newStartMenuLink" "$INSTDIR\H3启动器.exe" "" "$INSTDIR\H3启动器.exe" 0 "" "" "${APP_DESCRIPTION}"
!macroend
