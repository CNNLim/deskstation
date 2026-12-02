; NSIS 头：需要 LogicLib（${If}/${While}）与 FileFunc（${GetFileName}）
!include "LogicLib.nsh"
!include "FileFunc.nsh"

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
  ;
  ; 卸载/升级时，「备份收纳箱 + 按计划还原」这两件重活只在**真有东西要处理**时才做。
  ;
  ; 出事经过：安装新版本时 NSIS 会先静默跑一遍旧卸载器，而这里原来无条件执行
  ;   · 把整个收纳箱（可能几 GB）xcopy 到桌面
  ;   · 再按 restore-plan 逐条搬回去
  ; 实测表现就是「安装卡住十分钟以上」，用户以为安装器死了。
  ;
  ; 现在先探测收纳箱里有没有内容：空就整段跳过（绝大多数升级都是空箱），
  ; 有内容才做备份 —— 用户文件「卸载不丢」的承诺不打折。
  ;
  ; 为什么不判断 --updated 参数：NSIS 里做子串判断需要 StrFunc 的 ${StrStr}，
  ; 而 ${StrFunc} 放在 .nsh 里编译不过（line 6 报 include error），
  ; 已验证走不通；用「有没有东西要搬」来判断更稳，也不依赖参数约定。
  ;
  StrCpy $R9 "$PROFILE\DeskStation\inbox"
  IfFileExists "$PROFILE\DeskStation\data\inbox-path.txt" 0 uninstCheck
    FileOpen $R8 "$PROFILE\DeskStation\data\inbox-path.txt" r
    FileReadUTF16LE $R8 $R2
    FileClose $R8
    StrCmp $R2 "" uninstCheck
      StrCpy $R9 $R2
  uninstCheck:
  IfFileExists "$R9\*.*" 0 uninstNothing
    DetailPrint "收纳箱里有文件：先备份到桌面，再按还原计划处理"
    !insertmacro doBackupInboxToDesktop
    !insertmacro doRestoreFromPlan
    Goto uninstDone
  uninstNothing:
    DetailPrint "收纳箱是空的：跳过备份与还原（数据目录本就不受影响）"
  uninstDone:
!macroend

!macro customInstall
  DetailPrint "程序文件已写入: $INSTDIR"
  DetailPrint "你的数据目录不受卸载影响，保存在: $PROFILE\DeskStation"

  ;
  ; 每次安装都留一个记号，下次启动时应用读到就当作「刚装过」：
  ;   · 外观恢复默认（浅色）、小窗不弹
  ;   · 重新问一遍「沿用上次的使用习惯，还是像新电脑一样全新开始」
  ;
  ; 为什么不能只靠版本号：同一个版本卸载重装、或拿同一个安装包再装一遍，
  ; 版本号没变，用户就永远看不到那个选择了 —— 而他要的是**每次重装都问**。
  ;
  ; 写在数据目录根下、不在 data 里：data 会被「全新开始」整体改名备份，
  ; 标记跟着走了就丢了。应用读完会立刻删掉，不会重复弹。
  ;
  CreateDirectory "$PROFILE\DeskStation"
  ClearErrors
  FileOpen $0 "$PROFILE\DeskStation\reinstalled.flag" w
  IfErrors markDone
    FileWrite $0 "installed by installer"
    FileClose $0
  markDone:
!macroend

;
; ══════════════════════════════════════════════════════════════
; 安装目录：默认值必须带 DeskStation 这一层
;
; 用户反馈「装到自定义盘/文件夹里，居然不会自动创建 DeskStation 文件夹，
; 还得用户自己建」。
;
; 说明（试过才知道的边界）：
;  · NSIS 装文件时本来就会自动建目录，所以「装完目录不存在」不会发生；
;    用户遇到的其实是**目录页**里要自己先建好那个文件夹才能选。
;  · 想在目录页选完之后自动补一层子目录，得用 customPageAfterChangeDir，
;    但那个宏的插入点不允许执行任何语句（连 StrCpy 都报
;    "command StrCpy not valid outside Section or Function"），走不通。
;  · 所以这里做能做的：把默认安装目录兜死成带 DeskStation 的路径。
;    用户在目录页只要不改路径，装出来就一定是 ...\DeskStation。
; ══════════════════════════════════════════════════════════════
!macro preInit
  ;
  ; 【已移除】这里曾经把默认安装目录强制补成「...\DeskStation」：
  ;     StrCpy $R0 "$INSTDIR" "" -13
  ;     若 $R0 != "\DeskStation" 则 $INSTDIR 追加一层
  ;
  ; 两个问题（都实测踩到）：
  ;   ① 取最后 13 个字符，而 "\DeskStation" 只有 12 个 —— 比较永远不相等，
  ;      每次安装都会再追加一层（…\DeskStation\DeskStation）。
  ;   ② 更关键：这里曾写成双反斜杠 "\\DeskStation"，NSIS 里会被解释成字面 \\，
  ;      于是拼出的 $INSTDIR 是坏路径 —— 实测 0.1.81 的 /S 静默安装
  ;      「什么都没装、也没有任何报错」（程序目录与注册表都空空）。
  ;
  ; 结论：在 preInit 里改默认路径不可靠，改到真正生效的两个时机去做：
  ;   · customInit —— 静默安装 /S、以及沿用上次目录的情况；
  ;   · .onVerifyInstDir —— 用户在目录页点了「浏览」选完文件夹之后。
  ; 函数见下面的 dsEnsureProductDir。
!macroend

;
; ══════════════════════════════════════════════════════════════
; 把安装目录补成「用户选的文件夹\DeskStation」
;
; 用户反馈：装到自定义文件夹时不会自己建 DeskStation 子目录，
; 还得自己先建好文件夹才能选。
;
; 做法：取末 10 个字符判断是否已以 DeskStation 结尾（正好 10 个字母，
; 老代码写 -13 所以永远不相等，才会一层层追加）。用 GetFullPathName
; 规范化，避免 "D:\" + "\DeskStation" 拼出双反斜杠。
; ══════════════════════════════════════════════════════════════
Function dsEnsureProductDir
  ${If} $INSTDIR == ""
    Return
  ${EndIf}

  ; 末尾多出来的反斜杠先去掉（"D:\Apps\" -> "D:\Apps"），最多剥三层防死循环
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

  ; 已经以 DeskStation 结尾就不再套一层。
  ; 用纯字符串判断，**不用 GetFullPathName**：实测那个 API 在这套脚本里返回空，
  ; 会把 $INSTDIR 清成 ""（scripts/test-installer-dir.nsi 六个用例全是空值）。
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

;
; 安装开始时把话说清楚：装过一次之后再装，会先跑旧版本的卸载程序，
; 那一段进度条属于卸载器 —— 用户会以为「进度条又自己重新加载了一遍」。
; ══════════════════════════════════════════════════════════════
!macro customInit
  DetailPrint "准备安装桌面工作站…"
  DetailPrint "如果这台电脑上装过旧版本，会先自动清理旧版本（那一段进度条属于卸载程序，属于正常现象）。"

  ; 先把目录补成 ...\DeskStation（静默安装走这里；有界面的走 .onVerifyInstDir）
  Call dsEnsureProductDir

  ;
  ; 安装目录兜底（0.1.88）。
  ;
  ; 用户反馈：自己卸载、再安装，卡在
  ;   「不能打开要写入的文件: C:\Program Files\1\DeskStation\uninstallerIcon.ico」
  ;
  ; 原因链：
  ;  · 安装器会把装过的目录记进 HKCU\Software\<APP_GUID> 的 InstallLocation，
  ;    重装时先读回来，直接沿用（升级时保持原位，本来是对的）。
  ;  · 这台电脑历史上装过「为所有用户」的版本，目录在 Program Files 下
  ;    （现在 C:\Program Files\DeskStation 还留着一个空目录）；那个路径连同
  ;    早期安装器「往路径后面追加层级」的 bug 一起被记了下来，于是变成
  ;    一个又坏又没权限的路径。
  ;  · 而现在的安装器是 perMachine:false（只装给当前用户，不申请管理员权限），
  ;    照旧往 Program Files 写卸载图标 → 被系统拒绝，就弹出那个框。
  ;
  ; 修法不猜路径对不对，直接实地试写一次：写不进去就退回当前用户默认目录，
  ; 并把那条坏记忆删掉，免得每次都踩。
  ClearErrors
  CreateDirectory "$INSTDIR"
  FileOpen $9 "$INSTDIR\.write-test" w
  ${If} ${Errors}
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\DeskStation"
    DeleteRegValue SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    DetailPrint "原安装目录不可写，已改回当前用户目录: $INSTDIR"
  ${Else}
    FileClose $9
    Delete "$INSTDIR\.write-test"
  ${EndIf}
!macroend

;
; ══════════════════════════════════════════════════════════════
; 目录页的钩子：用户点「浏览」选了 D:\\Apps，离开页面时这里会把它
; 规范成 D:\\Apps\\DeskStation（只补一层，已经以 DeskStation 结尾就不动）。
;
; 为什么不是 customPageAfterChangeDir：那个宏的插入点不是函数体，
; 里面不能执行任何语句（StrCpy 都会报 "not valid outside Section or Function"）。
; .onVerifyInstDir 是 NSIS 官方给目录页留的回调，正好能执行语句。
; ══════════════════════════════════════════════════════════════
Function .onVerifyInstDir
  Call dsEnsureProductDir
FunctionEnd
