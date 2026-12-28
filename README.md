<div align="center">

<img src="src/assets/icon.png" width="112" alt="Deck icon" />

# Deck

**A calm launcher for your Windows apps, with a music player and a desktop clock.**

[![Download for Windows](https://img.shields.io/badge/DOWNLOAD-WINDOWS-0078D4?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/damsarachethiyaa-dev/deck/releases/latest)

![Downloads](https://img.shields.io/github/downloads/damsarachethiyaa-dev/deck/total?style=flat-square) ![Release](https://img.shields.io/github/v/release/damsarachethiyaa-dev/deck?style=flat-square) ![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)

<img src="docs/screenshot.png" width="340" alt="Deck window with search, favorites and all apps" />

</div>

## What it does

- **Your apps in one place:** installed apps A to Z, with favorites on top.
- **Search:** apps, files and the web, plus a calculator and unit converter. Press `Ctrl` `Alt` `Space`.
- **Music player:** shows what is playing (Spotify, YouTube and others), with play, skip, seek and app volume.
- **System stats:** CPU, GPU and memory.
- **Sits where you want:** left or right side of any screen, above other apps or on the desktop.
- **Desktop clock:** movable, resizable and lockable.
- **OBS buttons:** go live, record and switch scenes.

## Install

1. Download `Deck-Setup.exe` from [Releases](https://github.com/damsarachethiyaa-dev/deck/releases/latest).
2. Run it. The installer is not code-signed, so Windows SmartScreen may warn you: choose **More info**, then **Run anyway**.

Needs Windows 10 (2004 or newer) or Windows 11, 64-bit.

## Privacy

Your settings and favorites stay on your PC. **Find sharper covers online** (on by default, can be turned off in Settings) sends song and video titles to YouTube, Deezer and Apple to find cover art.

## Build it yourself

Needs [Node.js](https://nodejs.org) and the [.NET 10 SDK](https://dotnet.microsoft.com/download).

```powershell
npm install
```

```powershell
npm run helper
```

```powershell
npm start
```

`npm run dist` builds the installer into `dist/`.

The clock uses the free **Anurati** font, which is not included in this repository. To get the same look from source, download it from its author and save it as `src/assets/fonts/Anurati.otf`.

## License

[MIT](LICENSE). The Quicksand font has its own licence, see [THIRD-PARTY.md](THIRD-PARTY.md).
