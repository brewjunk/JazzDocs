!include "nsDialogs.nsh"
!include "LogicLib.nsh"

Var FileAssocDialog
Var PdfCheckbox
Var MdCheckbox
Var NewMdCheckbox

!macro NSIS_HOOK_PREFINISHPAGE
  Page custom JazzDocsFileAssocPageCreate JazzDocsFileAssocPageLeave

  Function JazzDocsFileAssocPageCreate
    Call SkipIfPassive
    IfSilent 0 +2
      Abort

    !insertmacro MUI_HEADER_TEXT "File Associations" "Choose optional Windows file associations for ${PRODUCTNAME}."
    nsDialogs::Create 1018
    Pop $FileAssocDialog
    ${If} $FileAssocDialog == error
      Abort
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 24u "Select the document types you want to register with 'Open with ${PRODUCTNAME}' in Windows Explorer:"
    Pop $0

    ${NSD_CreateCheckbox} 0 32u 100% 14u 'Associate .pdf files ("Open with ${PRODUCTNAME}")'
    Pop $PdfCheckbox
    ${NSD_SetState} $PdfCheckbox ${BST_CHECKED}

    ${NSD_CreateCheckbox} 0 52u 100% 14u 'Associate .md files ("Open with ${PRODUCTNAME}")'
    Pop $MdCheckbox
    ${NSD_SetState} $MdCheckbox ${BST_CHECKED}

    ${NSD_CreateCheckbox} 0 72u 100% 14u 'Add "New Markdown File" to the right-click menu of folders'
    Pop $NewMdCheckbox
    ${NSD_SetState} $NewMdCheckbox ${BST_CHECKED}

    nsDialogs::Show
  FunctionEnd

  Function JazzDocsFileAssocPageLeave
    ${NSD_GetState} $PdfCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      WriteRegStr SHCTX "Software\Classes\JazzDocs.pdf" "" "PDF Document"
      WriteRegStr SHCTX "Software\Classes\JazzDocs.pdf\DefaultIcon" "" "$INSTDIR\jazz-pdf.ico,0"
      WriteRegStr SHCTX "Software\Classes\JazzDocs.pdf\shell\open" "" "Open with ${PRODUCTNAME}"
      WriteRegStr SHCTX "Software\Classes\JazzDocs.pdf\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
      WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "JazzDocs.pdf" ""
    ${Else}
      DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "JazzDocs.pdf"
      DeleteRegKey SHCTX "Software\Classes\JazzDocs.pdf"
    ${EndIf}

    ${NSD_GetState} $MdCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      WriteRegStr SHCTX "Software\Classes\JazzDocs.md" "" "Markdown Document"
      WriteRegStr SHCTX "Software\Classes\JazzDocs.md\DefaultIcon" "" "$INSTDIR\jazz-md.ico,0"
      WriteRegStr SHCTX "Software\Classes\JazzDocs.md\shell\open" "" "Open with ${PRODUCTNAME}"
      WriteRegStr SHCTX "Software\Classes\JazzDocs.md\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
      WriteRegStr SHCTX "Software\Classes\.md\OpenWithProgids" "JazzDocs.md" ""
    ${Else}
      DeleteRegValue SHCTX "Software\Classes\.md\OpenWithProgids" "JazzDocs.md"
      DeleteRegKey SHCTX "Software\Classes\JazzDocs.md"
    ${EndIf}

    ${NSD_GetState} $NewMdCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\JazzDocs.NewMarkdown" "" "New Markdown File"
      WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\JazzDocs.NewMarkdown" "Icon" "$INSTDIR\jazz-md.ico,0"
      ; The dot keeps the backslash of a drive such as C:\ from escaping the quote.
      WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\JazzDocs.NewMarkdown\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --new-markdown "%V\."'
    ${Else}
      DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\JazzDocs.NewMarkdown"
    ${EndIf}

    System::Call 'Shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  FunctionEnd
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "JazzDocs.pdf"
  DeleteRegKey SHCTX "Software\Classes\JazzDocs.pdf"
  DeleteRegValue SHCTX "Software\Classes\.md\OpenWithProgids" "JazzDocs.md"
  DeleteRegKey SHCTX "Software\Classes\JazzDocs.md"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\JazzDocs.NewMarkdown"
  System::Call 'Shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
