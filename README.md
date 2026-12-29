# Test website

A small website for private text sessions, built in stages.

| Folder or file | What it is |
| --- | --- |
| `js/config.js` | Site name, contact email and helplines. Change simple things here. |
| `css/style.css` | Colours and design. The colours are at the top. |
| `*.html` | One file per page. `admin.html`, `chats.html` and `clients.html` are for the advisor. |
| `supabase/` | The database setup, in number order. |
| `js/thread.js` | The message list and writing box, shared by `chat.html` (client) and `chats.html` (advisor). |
| `email/Code.gs` | The email sender. It runs in Google Apps Script, not on this website. |
| `vendor/` | Supabase's own code, version 2.121.0. Do not edit. |

Never put a key starting with `sb_secret_`, a `service_role` key, a password or
client data in this repository. Everyone can read it.

Fonts: Bellefair and Jost, both under the SIL Open Font License.
