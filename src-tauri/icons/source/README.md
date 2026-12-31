# Sources of the logo

- `fettle-icon.svg`: the app icon, with the shape and the margin of a Mac app
- `fettle-icon-small.svg`: the same for 16 and 32 px, drawn on a grid of 16 px
- `fettle-mark.svg`, `fettle-mark-mono.svg`: only the F, in two colors or in the color of the text
- `fettle-artwork.svg`: the whole square, without rounded corners

`bunx tauri icon src-tauri/icons/source/fettle-icon.svg` creates all files again, but it takes the large drawing for every size. Replace 16 and 32 px in `icon.icns` (with `iconutil`) and `32x32.png` with the small one afterwards.

`../badges` has the numbers that Windows shows on the button in the taskbar, 32 px large. macOS draws its own. `../tray` has the small icon with these numbers for the notification area.

`../installer.bmp` is `fettle-installer.svg` at 328 x 628 px, twice the size that the installer for Windows shows. It has to be a BMP with 24 bits per pixel.
