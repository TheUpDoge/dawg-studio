# Third-party notices

DAWG Studio's own code is under the [MIT License](LICENSE). It includes or loads the following.

## Fonts (embedded)

Latin subsets of these fonts are embedded in `index.html` as data URIs. The font files are in `src/fonts/`, taken from the [Fontsource](https://fontsource.org) packages. They are licensed under the **SIL Open Font License, Version 1.1**; the full license text is in [src/fonts/OFL.txt](src/fonts/OFL.txt).

| Font | Copyright |
| --- | --- |
| Barlow Semi Condensed (500, 700) | Copyright 2017 The Barlow Project Authors |
| Michroma (400) | Copyright 2011 The Michroma Project Authors |
| Share Tech Mono (400) | Copyright (c) 2012, Carrois Type Design, Ralph du Carrois, with Reserved Font Name "Share" |

## lamejs (loaded at runtime)

The first time someone exports an MP3, the page loads [lamejs](https://github.com/zhuker/lamejs) 1.2.1 from `https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js`. lamejs is licensed under the **GNU Lesser General Public License v3.0** (LGPL-3.0). It is not bundled into this repository, and DAWG Studio works without it; WAV export does not need it.
