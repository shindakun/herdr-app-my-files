# herdr-app-my-files

A Files panel for the [Herdr desktop app](https://github.com/herdrdev/herdr-app). It extends the shipped `files` mod with these features:

- **Wrap**: a header button turns line wrap on or off for text files.
- **Images**: PNG, JPEG, GIF, WebP, BMP, SVG, ICO and TIFF files show in the panel.
- **Markdown**: Markdown files show rendered. The **Rendered** button switches to the source.
- **Wikilinks**: `[[Note]]`, `[[Note|label]]`, `[[Note#Heading]]` and `![[file]]` show as links in rendered Markdown. A target resolves next to the file first, then by path, then by name anywhere under the folder. In a Git repo, the name search uses the repo's file list. If no file name matches, an Obsidian alias from a note's frontmatter (`aliases:` or `alias:`) matches. Aliases work in Git repos only. Wikilinks in code stay as text.
- **Links**: a file link in rendered Markdown opens the target in the panel. A web link opens in the browser. The **←** button goes back one file, then to the file list.

## Requirements

- herdr-app 0.1.18 or later.
- The default app home, `~/.config/herdr-app`.
- `sh` for image preview, or PowerShell on Windows. Image preview works for local files only.

## Install

1. Clone the repository into the mods folder. The folder name must be `my-files`.

   ```sh
   git clone https://github.com/shindakun/herdr-app-my-files ~/.config/herdr-app/mods/my-files
   ```

2. Duplicate the main layout.

   ```sh
   herdr-app do layout.clone '{"name":"main","as":"my-main"}'
   ```

3. In `~/.config/herdr-app/layouts/my-main.json`, change `"mod": "files"` to `"mod": "my-files"`.
4. Make sure that `herdr-app status` shows an empty `errors` list.

## Settings

The buttons store their state as shared values. The state stays after a restart.

| Key | Default | Controls |
|---|---|---|
| `my-files.wrap` | `true` | Line wrap |
| `my-files.markdown` | `true` | Rendered Markdown |

## Image cache

The `image()` element loads files from the app home only. The mod copies the selected image to `~/.config/herdr-app/cache/my-files/`. The folder holds one image at a time. The mod deletes the copy when you leave the image and when the mod starts.

## Mod API

Herdr writes the mod reference into the app home on each start:

- `~/.config/herdr-app/AGENTS.md`: layouts, mods, overlays and the app API.
- `~/.config/herdr-app/herdr.d.ts`: app data and commands.
- `~/.config/herdr-app/gpui-kit.d.ts`: UI elements.

The same guide is in the herdr-app repository at [`defaults/AGENTS.md`](https://github.com/herdrdev/herdr-app/blob/master/defaults/AGENTS.md).

## License

Apache-2.0. The code and icons come from the `files` mod in [herdr-app](https://github.com/herdrdev/herdr-app), which uses the same license.
