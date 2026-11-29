;
; 卸载复原：把被收纳的文件放回原位置。
;
; 产品原则（用户明确要求）：
;  1. 卸载后，原本桌面/文件夹里的东西必须复原到原位
;  2. 收纳箱里后来新增的东西全部保留，绝不删除
;  3. 无论复原成功与否都不能阻止卸载，更不能删用户数据
;
; 实现要点（每一条都是踩坑换来的）：
;  - 挂在 customUnInstall，不碰 customRemoveFiles。
;    后者是 electron-builder 删除程序文件的默认宏，覆盖它会导致程序删不掉。
;  - 纯 NSIS 文件操作，不执行任何 exe。
;    实测本机 nsExec 启动主程序返回 9，依赖跑程序必然失败。
;  - 清单是两个平行文件（一行一个路径、行号对应），避免在 NSIS 里拆字符串。
;  - 清单用 UTF-16LE + BOM 写入，并用 FileReadUTF16LE 读取。
;    NSIS 是 Unicode 安装器，用普通 FileRead 读 UTF-8 会把中文路径读坏。
;  - IfFileExists 的第二参数是「存在时跳转」、第三是「不存在时跳转」。
;    要搬回的条件是「当前位置存在」且「原始位置不存在」，别写反。
;

!macro doRestoreFromPlan
  StrCpy $R9 "$PROFILE\DeskStation\data"
  StrCpy $R6 "0"
  StrCpy $R5 "0"

  IfFileExists "$R9\restore-src.txt" 0 planMissing
  IfFileExists "$R9\restore-dst.txt" 0 planMissing
    FileOpen $R8 "$R9\restore-src.txt" r
    FileOpen $R4 "$R9\restore-dst.txt" r

    planLoop:
      ClearErrors
      FileReadUTF16LE $R8 $R2
      IfErrors planClose
      ClearErrors
      FileReadUTF16LE $R4 $R1
      IfErrors planClose

      ; 去掉行尾 CR/LF
      StrCpy $R3 $R2 1 -1
      StrCmp $R3 "$\n" 0 +2
        StrCpy $R2 $R2 -1
      StrCpy $R3 $R2 1 -1
      StrCmp $R3 "$\r" 0 +2
        StrCpy $R2 $R2 -1
      StrCpy $R3 $R1 1 -1
      StrCmp $R3 "$\n" 0 +2
        StrCpy $R1 $R1 -1
      StrCpy $R3 $R1 1 -1
      StrCmp $R3 "$\r" 0 +2
        StrCpy $R1 $R1 -1

      StrCmp $R2 "" planLoop
      StrCmp $R1 "" planLoop

      ; 只处理：当前位置存在（否则早被手动移走），且原始位置还空着（避免覆盖）
      IfFileExists "$R1" 0 planSkip
      IfFileExists "$R2" planSkip 0

      ; 建好原始目录（截掉文件名部分）
      StrCpy $R0 "$R2"
      trimLoop:
        StrCpy $R3 $R0 1 -1
        StrCmp $R3 "\" trimDone
        StrCmp $R3 "/" trimDone
        StrCmp $R3 "" trimDone
        StrCpy $R0 $R0 -1
        Goto trimLoop
      trimDone:
      StrCpy $R0 $R0 -1
      CreateDirectory "$R0"

      ClearErrors
      Rename "$R1" "$R2"
      IfErrors planCopy
        IntOp $R6 $R6 + 1
        Goto planLoop

      planCopy:
        ; 跨卷时 Rename 会失败，退化为复制后删除
        ClearErrors
        CopyFiles /SILENT "$R1" "$R2"
        IfErrors planSkipFail
          Delete "$R1"
          IntOp $R6 $R6 + 1
          Goto planLoop

      planSkipFail:
      planSkip:
        IntOp $R5 $R5 + 1
        Goto planLoop

    planClose:
    FileClose $R8
    FileClose $R4
  planMissing:

  DetailPrint "已把 $R6 个被收纳的文件放回原位置（跳过 $R5 个）。"
  DetailPrint "你的数据（收纳箱、索引）保留在: $PROFILE\DeskStation"
!macroend

; 兜底：把整个收纳箱内容再复制一份到桌面。
; 用户明确要求「卸载不能带走用户数据，得保留复原，或者在桌面复制一份收纳箱里全部内容」。
; 复原 + 桌面备份双保险：即使某些文件因原位置被占用没能复原，桌面上也有一份完整副本。
;
; 注意：备份必须在「复原之前」执行，否则文件已经被搬回原处，备份就是空的（踩过这个坑）。
; 收纳箱可能不止一个，位置由应用写在 inbox-path.txt 里；没有就用默认位置。
!macro doBackupInboxToDesktop
  StrCpy $R9 "$PROFILE\DeskStation\inbox"
  IfFileExists "$PROFILE\DeskStation\data\inbox-path.txt" 0 backupHavePath
    FileOpen $R8 "$PROFILE\DeskStation\data\inbox-path.txt" r
    FileReadUTF16LE $R8 $R2
    FileClose $R8
    ; 去行尾 CR/LF
    StrCpy $R3 $R2 1 -1
    StrCmp $R3 "$\n" 0 +2
      StrCpy $R2 $R2 -1
    StrCpy $R3 $R2 1 -1
    StrCmp $R3 "$\r" 0 +2
      StrCpy $R2 $R2 -1
    StrCmp $R2 "" backupHavePath
      StrCpy $R9 $R2
  backupHavePath:

  IfFileExists "$R9\*.*" 0 backupDone
    StrCpy $R7 "$DESKTOP\桌面工作站-收纳箱备份"
    StrCpy $R6 "1"
    backupPickName:
      IfFileExists "$R7\*.*" 0 backupGo
      StrCpy $R7 "$DESKTOP\桌面工作站-收纳箱备份-$R6"
      IntOp $R6 $R6 + 1
      Goto backupPickName
    backupGo:
    CreateDirectory "$R7"
    ; 目的路径不要写成 "$R7\"：反斜杠紧贴引号在 NSIS 里会把引号吃掉（踩过坑）
    nsExec::Exec '"$SYSDIR\xcopy.exe" "$R9\*.*" "$R7" /E /I /Y /Q'
    Pop $R0
    ; 兜底：xcopy 万一不可用，用 NSIS 原生复制再补一层
    CopyFiles /SILENT "$R9\*.*" "$R7"
    DetailPrint "收纳箱内容已复制到: $R7"
  backupDone:
!macroend

; 顺序很重要：先备份（箱里东西最全），再复原
!macro customUnInstall
  !insertmacro doBackupInboxToDesktop
  !insertmacro doRestoreFromPlan
!macroend
