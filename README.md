# dmtop

Chat in an Instagram DM from your terminal while Brave stays in the background. Built with TypeScript, Ink and Playwright Core. The app attaches to the Brave window you already use. There’s no browser extension, second browser, backend or database.

## Start on macOS

Use Node.js 20.18 or newer with npm and an up-to-date Brave installation. On an Apple Silicon Mac with Homebrew, run these commands once from the project directory.

```sh
npm ci
ln -s "$PWD/dmtop" /opt/homebrew/bin/dmtop
dmtop --demo
```

The install builds the CLI. The link makes `dmtop` available from any directory. Keep this project in place. The demo uses fictional conversations in memory and never connects to Brave. Open Noah’s chat and press **Tab** to try the photo viewer. Press **Ctrl+C** to quit.

1. In your existing Brave window, open `brave://inspect/#remote-debugging` and enable remote debugging.
2. Open your [Instagram inbox](https://www.instagram.com/direct/inbox/) or a DM thread. Leave the inbox sidebar visible. A single tab is enough.
3. Run `dmtop` from any directory. Approve the connection prompt in Brave, then return to the terminal.
4. Choose a conversation with **↑ / ↓** and press **Enter**. Already open chats appear first with a **● open** marker. Other rows show the age of the last message. Selecting one switches the existing Brave tab and may mark messages as seen.
5. Check the name and handle in the title bar. Type a reply and press **Enter** to send. Press **Esc** to pick another chat.

The launcher uses `/opt/homebrew/bin/node` when available and falls back to the Node on your PATH. If you skip the link, run `npm start` or `npm run demo` in the project directory.

## Keys

| In | Key | Action |
| --- | --- | --- |
| Picker | ↑ / ↓ or k / j | Select a conversation |
| Picker | Page Up / Page Down | Move by a page of conversations |
| Picker | Enter / r | Open the selection / refresh the list |
| Chat | ↑ / ↓ or Page Up / Page Down | Scroll by line or page. On a Mac keyboard, try Fn + ↑ / ↓ for pages. |
| Chat | End or Fn + → | Jump to the latest messages while scrolled up |
| Chat | Tab | Open the last visible photo, including a `[Photo]` placeholder, or the latest photo if none are on screen |
| Photo | ← / → or scroll | Browse photos in the loaded message history |
| Photo | r | Retry an unavailable preview |
| Photo | Esc or Tab | Return to your draft without sending |
| Picker or chat | Mouse wheel / two-finger scroll | Move through conversations or messages in terminals that forward mouse events |
| Reply | ← / →, Backspace | Edit by character, including combined emoji |
| Reply | Ctrl+A / Ctrl+E | Move to the start / end |
| Reply | Ctrl+W / Ctrl+U | Erase the previous word / clear the draft |
| Reply | Enter | Send once through Instagram’s composer |
| Chat | Esc | Return to the picker and discard the terminal draft |
| Anywhere | Ctrl+C | Disconnect and leave Brave and its tabs open |

Use **Control+Command+Space** for the macOS emoji picker. Pasted line breaks become spaces. Messages and long drafts wrap to fit the terminal. The minimum size is 28 columns by 10 rows.

**✓ Seen** appears beside your latest outgoing text or photo when Instagram shows a read receipt in the chat. It updates automatically. If receipts are disabled or Instagram shows no receipt, dmtop leaves the marker off. A missing marker doesn’t mean the message is unread.

**New message alerts** use your terminal’s bell. It rings once when one or more incoming messages arrive together in the open chat, even while you scroll or view a photo. Opening a chat, loading history, sending replies and receiving read receipts stay quiet. Press **Esc** to leave the chat and stop alerts.

In iTerm2, open [Settings → Profiles → Terminal](https://iterm2.com/documentation-preferences-profiles-terminal.html). Enable **Show bell icon in tabs** for a visual alert and turn off **Silence bell** for sound. To test your settings without sending a DM, run `printf '\a'` in a shell.

## Photo previews

Regular photos appear as small color thumbnails in the conversation. As you scroll, dmtop loads missing previews for the messages on your terminal screen. **Tab** opens the photo viewer, where the arrows move between photos even if their previews are still loading. While the viewer is open, Enter and pasted text have no effect. Your draft stays in place.

Apple Terminal, Alacritty and multiplexers such as tmux use colored character cells. Larger windows show more detail. In the expanded view, dmtop can also display PNGs directly using the [iTerm2 inline image format](https://iterm2.com/documentation-images.html) or the [kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/).

dmtop briefly scrolls the selected Brave chat to an older photo, waits for Instagram to display it and restores the previous position. Tall images are captured in visible sections. It checks the conversation, photo and position before and after each capture. It keeps up to 24 previews in memory per open chat, each at most 384 pixels on its longest side. Older previews can load again when you return to them.

dmtop never clicks media, fetches image URLs or writes photos to disk. A photo that Instagram hides or covers, or that fails to load, can remain labeled `[Photo]`. Press **Tab** to try opening its preview, then **r** to retry if needed.

## What dmtop does

- It reads Brave’s local debugging address from `~/Library/Application Support/BraveSoftware/Brave-Browser/DevToolsActivePort` and connects over loopback using [Playwright’s connectOverCDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp). Approve only a connection you initiated. You can turn remote debugging off in Brave after quitting.
- The picker reads open DM headers and the names and ages Instagram has rendered in one inbox sidebar. It skips preview text. When you select a recent chat, dmtop checks the row, clicks it and waits for the new thread URL, selected row and header to agree. Only the selected conversation gets a message observer. Everything stays in memory. dmtop uses the rendered UI without fetching cookies, passwords or private Instagram endpoints.
- A MutationObserver follows the conversation. To fill the terminal and load older messages as you scroll up, dmtop briefly scrolls the selected chat in Brave and restores its position. It keeps up to 500 recent message slots while the chat is open. Incoming messages use mint and `‹`, yours use violet and `›`. A time prefixed with `~` is when dmtop first saw a new message. Older messages without a visible timestamp have no time label.
- Replies stay in the terminal until Enter. dmtop checks the tab URL, thread header, profile link when present, and editor before inserting text. It checks them again along with the exact draft before submitting. It refuses to overwrite an existing browser draft. If a send is unconfirmed, check Brave before trying again. There are no automatic retries.
- The MVP sends text and emoji. Videos and unsupported media may appear as an attachment label. Instagram controls what the page renders and when it updates. Keep the selected tab open and loaded.

## Troubleshooting

If a recent chat is missing, make sure the sidebar is visible in Brave, scroll the inbox until the row appears and press **r** in the picker. For duplicate names, open the desired thread directly in Brave. Finish any draft in Brave before switching chats. If the tab changes, closes or reloads, press **Esc** and choose it again. A missing or ambiguous header or composer blocks sending. If Brave disconnects, quit and restart dmtop.

If the connection fails, check the remote debugging toggle, approve Brave’s prompt, and make sure your terminal can read the address file above. The default macOS Brave profile location is used. No Playwright browser download is needed.

## Development

`npm run build` compiles the source. `npm test` rebuilds and runs local tests against a simulated Instagram DOM and terminal. The tests never open a browser or send real messages.
