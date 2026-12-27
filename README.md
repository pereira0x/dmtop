# dmtop

Read and reply to Instagram DMs from your terminal while Brave stays in the background. Switch chats, scroll through history and open photos with the keyboard. The terminal bell alerts you to new messages in the open chat.

[Try the demo](#try-the-demo) · [Connect to Brave](#connect-to-brave-on-macos) · [Keyboard shortcuts](#keyboard-shortcuts) · [Troubleshooting](#troubleshooting)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/demo.png">
  <img src="docs/demo.gif" alt="The dmtop demo switches from Mira to Noah, opens two landscape photos, then types and sends a sample reply.">
</picture>

*Recorded in demo mode with fictional chats and generated landscapes. [View a still frame](docs/demo.png).*

## Try the demo

Use [Node.js 24 LTS](https://nodejs.org/en/download) with npm, Git and an interactive terminal. The demo runs locally without Brave or an Instagram account.

```sh
git clone https://github.com/pereira0x/dmtop.git
cd dmtop
npm ci
npm run demo
```

`npm ci` installs the locked dependencies and builds the CLI. To replay the example, press **↓** and **Enter** to open Noah’s chat, **Tab** to enlarge the blue photo, then **←** to see the sunset. Press **Esc**, type a reply and hit **Enter**. Demo replies disappear when you quit with **Ctrl+C**.

## Connect to Brave on macOS

Live mode uses the Instagram tab in your existing [Brave](https://brave.com/download/) window. You only sign in through Instagram. There’s no browser extension, API key or separate Playwright browser to install.

> [!IMPORTANT]
> [Remote debugging](https://developer.chrome.com/blog/remote-debugging-port) gives a connected program broad access to your browser. Approve only a connection you just started. Opening a chat can mark messages as seen. In live mode, **Enter** in the reply box sends a real DM.

1. In Brave, sign in to [Instagram](https://www.instagram.com/direct/inbox/) and leave the inbox sidebar visible. You can also open a specific thread.
2. Enter `brave://inspect/#remote-debugging` in the address bar and enable remote debugging.
3. After [installing dmtop](#try-the-demo), run `npm start` in the project directory. Approve the connection prompt in Brave, then return to your terminal.
4. Choose a conversation with **↑** or **↓** and press **Enter**. Chats marked **● open** already have a tab. Selecting a recent chat switches the existing inbox tab.
5. Check the name and handle in the title bar before replying. Type your message and press **Enter** to send text or emoji.
6. Press **Esc** to return to the picker or **Ctrl+C** to disconnect. Your Brave tabs stay open. Turn off remote debugging when you’re done.

### Run from any directory

On macOS, you can link the included launcher into a directory on your `PATH`. For example, on an Apple Silicon Mac with Homebrew, run these commands from the checkout.

```sh
ln -s "$PWD/dmtop" /opt/homebrew/bin/dmtop
dmtop --demo
```

Keep the checkout in place. Run `dmtop` for live mode or `dmtop --help` for a reminder. The launcher prefers `/opt/homebrew/bin/node` and falls back to the Node on your `PATH`.

## Keyboard shortcuts

| Where | Keys | Action |
| --- | --- | --- |
| Picker | ↑ / ↓ or k / j | Select a conversation |
| Picker | Enter / r | Open the selection / refresh the list |
| Picker or chat | Page Up / Page Down | Move by a page |
| Chat | ↑ / ↓ | Scroll by line and load older messages |
| Chat | End | Jump to the latest messages while scrolled up |
| Chat | Tab | Enlarge the last visible photo or the latest one if none are on screen |
| Photo | ← / → or scroll | Browse photos in the loaded history |
| Photo | r | Retry a missing preview |
| Photo | Esc or Tab | Return to your draft without sending |
| Reply | ← / → or Backspace | Move or delete one character, including a combined emoji |
| Reply | Ctrl+A / Ctrl+E | Move to the start / end |
| Reply | Ctrl+W / Ctrl+U | Erase the previous word / clear the draft |
| Reply | Enter | Send once through Instagram’s composer |
| Chat | Esc | Discard the terminal draft and return to the picker |
| Anywhere | Ctrl+C | Disconnect and quit |

On a Mac keyboard, try **Fn+↑ / ↓** for paging, **Fn+→** for End and **Control+Command+Space** for emoji. Pasted line breaks become spaces. The mouse wheel and two-finger scrolling work in terminals that forward mouse events. Use a window at least 28 columns wide and 10 rows tall.

## Reading a chat

- **Mint `‹` marks incoming messages** and violet `›` marks yours. A time starting with `~` is when dmtop first saw a new message. Older messages may have no visible timestamp.
- **✓ Seen** appears beside your latest outgoing text or photo when Instagram displays a receipt. A missing marker doesn’t tell you whether the message was read.
- **The terminal bell rings once per batch** of new incoming messages in the open chat, including while you scroll or view a photo. Opening a chat, loading history and receiving read receipts stay quiet. Leave the chat to stop alerts.
- **Photo thumbnails** use colored terminal cells. The expanded viewer also supports the [iTerm2 inline image format](https://iterm2.com/documentation-images.html) and the [kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/). Enter and pasted text have no effect in the viewer. Videos and other unsupported media may appear as attachment labels.

## Privacy and limitations

dmtop is an unofficial client built with TypeScript, Ink and Playwright Core. It reads the interface Instagram renders in Brave, so changes to the site can affect what it can display or send.

- **The browser connection is local.** dmtop reads `~/Library/Application Support/BraveSoftware/Brave-Browser/DevToolsActivePort` and uses [Playwright over CDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp) on `127.0.0.1`. It doesn’t ask for your password, export cookies or call private Instagram APIs.
- **The picker skips message previews.** It reads open DM headers and the names and ages in one rendered sidebar. Only the selected conversation gets a message observer.
- **History and previews stay in memory.** dmtop keeps up to 500 message slots and 24 photo previews per open chat. It briefly scrolls the Brave thread to load history or capture a visible photo, then restores the previous position. Previews are at most 384 pixels on their longest side. dmtop doesn’t save a chat archive or write photos to disk.
- **Replies stay in the terminal until Enter.** dmtop checks the thread, header, profile link when present, editor and exact draft before submitting. It refuses to overwrite an existing browser draft and never retries a send automatically.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| Cannot connect | Use the default macOS Brave profile location. Check the remote debugging toggle, approve Brave’s prompt and make sure your terminal can read the address file above. Restart dmtop after a disconnect. |
| A chat is missing or has a duplicate name | Scroll the inbox in Brave until the row appears and press **r** in the picker. For duplicate names, open the exact thread in Brave first. |
| Chat paused or sending blocked | Finish any existing Brave draft. If the tab changed, closed or reloaded, reopen the chat in Brave and reselect it with **Esc** and **Enter**. |
| Send unconfirmed | Check the conversation **and** the draft in Brave before retrying to avoid sending twice. |
| Only `[Photo]` appears | Press **Tab**, then **r**. Hidden, covered or unloaded photos may stay unavailable. |
| No notification sound | Run `printf '\a'` in a shell to test the terminal bell. In [iTerm2 settings](https://iterm2.com/documentation-preferences-profiles-terminal.html), turn off **Silence bell** or enable **Show bell icon in tabs**. |

## Development

```sh
npm run build
npm test
```

The test suite rebuilds the CLI and runs against a simulated Instagram page and terminal. It doesn’t open Brave or send real messages.

The CLI runs on Node.js 20.18 or newer. Use Node.js 24 LTS to avoid engine warnings from the test dependencies. The test command enables [loading ES modules with `require()`](https://nodejs.org/api/modules.html#loading-ecmascript-modules-using-require) for older Node versions.
