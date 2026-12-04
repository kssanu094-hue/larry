# Larry

A keyboard-first PDF reader with a dark, old-school look, for Linux and Windows.

![Larry film: the window comes apart, then each feature in turn](docs/larry-film.webp)

[Download the video with sound](https://github.com/kssanu094-hue/larry/raw/main/docs/larry-film.mp4) (30 seconds, 7 MB)

Click a word and Larry shows what it means, using an offline WordNet dictionary that picks the sense fitting the sentence. You can switch between light, dark and sepia, search the book, view two pages side by side, or hide everything but the page. If you add your own API key, you can also ask an AI about the document. There is no account to create.

## Install

| System | File |
|---|---|
| Fedora | [Larry-0.3.0-1.x86_64.rpm](https://github.com/kssanu094-hue/larry/raw/main/assets/packages/linux/Larry-0.3.0-1.x86_64.rpm) |
| Linux Mint, Ubuntu, Debian | [Larry_0.3.0_amd64.deb](https://github.com/kssanu094-hue/larry/raw/main/assets/packages/linux/Larry_0.3.0_amd64.deb) |
| Windows 10/11 installer | [Larry_0.3.0_x64_en-US.msi](https://github.com/kssanu094-hue/larry/raw/main/assets/packages/Larry_0.3.0_x64_en-US.msi) |
| Windows 10/11 portable | [Larry_0.3.0_x64_portable.exe](https://github.com/kssanu094-hue/larry/raw/main/assets/packages/Larry_0.3.0_x64_portable.exe) |

All builds are 64-bit. The Fedora package is the newest one, built on Fedora 43. The others are older and don't have the latest text and zoom fixes.

Fedora (the package isn't signed, hence `--nogpgcheck`):

```bash
sudo dnf install --nogpgcheck ./Larry-0.3.0-1.x86_64.rpm
```

Mint, Ubuntu or Debian (Mint 22, Ubuntu 24.04, Debian 12 or newer):

```bash
sudo apt install ./Larry_0.3.0_amd64.deb
```

On Windows, SmartScreen may warn because the files aren't code-signed. Click More info, then Run anyway. The portable version keeps its settings next to itself if you put an empty `portable.txt` there.

To check a download, compare it with [SHA256SUMS](assets/packages/linux/SHA256SUMS) (Linux) or the hashes in [the packages page](assets/packages/README.md) (Windows).

## A few keys

| Key | What it does |
|---|---|
| J / K | Next or previous page |
| D | Light, dark, sepia |
| / | Search |
| 2 | Two pages |
| F | Hide everything but the page |
| Ctrl+K | Every command |
| ? | Full key list |

Keys can be remapped. [Using and building Larry](docs/USAGE.md) has the full list, AI setup, where your data is stored and how to build from source.

## Credits

- Dictionary: WordNet 3.1, Princeton University, under the WordNet licence.
- PDF rendering: pdf.js (`pdfjs-dist`).
- Pixel font: VT323, under the SIL Open Font License.
- Cat icon: an original drawing, `assets/larry.svg`.
