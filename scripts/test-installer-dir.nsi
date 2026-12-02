; Minimal harness that runs the exact dsEnsureProductDir code from build/installer.nsh
; so we can answer: does a user-chosen install folder get a DeskStation subfolder?
;
; Build: makensis -INPUTCHARSET UTF8 scripts/test-installer-dir.nsi
; Run:   test-installer-dir.exe  (silent, writes ds-dir-test.txt next to itself)

!include "FileFunc.nsh"
!include "LogicLib.nsh"

OutFile "test-installer-dir.exe"
RequestExecutionLevel user
SilentInstall silent

Section
  StrCpy $9 "$EXEDIR\ds-dir-test.txt"
  FileOpen $8 "$9" w

  StrCpy $7 "deskstation"
  ${If} $7 == "DeskStation"
    FileWrite $8 "strcmp: case-insensitive OK$\r$\n"
  ${Else}
    FileWrite $8 "strcmp: CASE-SENSITIVE (problem)$\r$\n"
  ${EndIf}

  StrCpy $INSTDIR "C:\Users\<用户名>\InstallTarget"
  Call dsEnsureProductDir
  FileWrite $8 "case1 existing-dir -> $INSTDIR$\r$\n"

  StrCpy $INSTDIR "C:\Users\<用户名>\InstallTarget\DeskStation"
  Call dsEnsureProductDir
  FileWrite $8 "case2 already-has-sub -> $INSTDIR$\r$\n"

  StrCpy $INSTDIR "C:\Users\<用户名>\Apps\deskstation"
  Call dsEnsureProductDir
  FileWrite $8 "case3 lowercase -> $INSTDIR$\r$\n"

  StrCpy $INSTDIR "C:\Users\<用户名>\Apps"
  StrCpy $INSTDIR "$INSTDIR\"
  Call dsEnsureProductDir
  FileWrite $8 "case4 trailing-backslash -> $INSTDIR$\r$\n"

  StrCpy $INSTDIR "C:\Program Files\My Apps"
  Call dsEnsureProductDir
  FileWrite $8 "case5 with-space -> $INSTDIR$\r$\n"

  StrCpy $INSTDIR ""
  Call dsEnsureProductDir
  FileWrite $8 "case6 empty -> [$INSTDIR]$\r$\n"

  FileClose $8
SectionEnd

; ===== identical to build/installer.nsh =====
Function dsEnsureProductDir
  ${If} $INSTDIR == ""
    Return
  ${EndIf}

  StrCpy $R4 0
  ${Do}
    StrCpy $R5 "$INSTDIR" "" -1
    ${If} $R5 != "\"
      ${ExitDo}
    ${EndIf}
    StrCpy $INSTDIR "$INSTDIR" -1
    IntOp $R4 $R4 + 1
  ${LoopUntil} $R4 >= 3
  ${If} $INSTDIR == ""
    Return
  ${EndIf}

  StrCpy $R2 "$INSTDIR" "" -11
  ${If} $R2 == "DeskStation"
    StrCpy $R3 "$INSTDIR" 1 -12
    ${If} $R3 == "\"
    ${OrIf} $R3 == ":"
      Return
    ${EndIf}
  ${EndIf}

  StrCpy $INSTDIR "$INSTDIR\DeskStation"
FunctionEnd
