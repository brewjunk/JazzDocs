# Zero-Auth Local-First Email Sharing

JazzDocs implements **Share** for Outlook/default Windows mail and Gmail without any accounts, OAuth flows, or cloud services: Outlook/default mail attaches the saved **Document** locally via Windows MAPI / Windows Share, while Gmail opens web compose in the user's browser with the filename pre-filled and copies the saved file to the clipboard for a single `Ctrl+V` paste. This preserves a minimalist, offline-first architecture while covering both requested email workflows.

## Considered Options

- **Google OAuth + Gmail API**: Would allow creating Gmail drafts with the attachment pre-loaded, rejected because it requires user sign-in, token storage, Google Cloud OAuth credentials, and ongoing API maintenance.
- **Outlook / Windows Share only**: Simpler, rejected because Gmail is an explicitly desired sharing workflow.

## Consequences

- Sharing requires the **Document** to be saved (and, for **PDF Documents**, embedded) on disk first; JazzDocs prompts the user to save/embed rather than silently creating hidden temporary copies.
- Gmail sharing requires one manual `Ctrl+V` in the opened browser compose window due to browser security restrictions on local file attachments via URL.
