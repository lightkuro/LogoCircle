/**
 * What changed for the people using LogoCircle, newest first. Only what can
 * be seen or used: no fixes to the build, tests or code behind it. The first
 * entry is the current version, shown in the LogoCircle menu.
 */
export interface Release {
  version: string;
  date: string;
  changes: string[];
}

export const CHANGELOG: Release[] = [
  {
    version: '1.48',
    date: '7 Dec 2026',
    changes: ['With something selected, tapping a color colors it, and tapping that color again opens it so the color itself can be changed. The selection stays'],
  },
  {
    version: '1.47',
    date: '7 Dec 2026',
    changes: [
      'PDF export has its own choices, shown after tapping PDF. Page: the size of the logo, A4 or Letter. Scale sets how big the logo is; Tile repeats it over the page, as many across as picked. The preview shows the page as it will come out',
      'Menus and lists are now checked wherever they open, and slid back in if any part is off the screen. This fixes the Add list of PhotoCircle Mix showing cut off at the left on a phone',
      'PhotoCircle Mix: Warp is a button in Crop, so the bar of tools is one shorter. W still opens it, and Warp has a button back to Crop',
    ],
  },
  {
    version: '1.46',
    date: '7 Dec 2026',
    changes: [
      'On phones, tapping Move or Selection in the Select list picks the usual one (Move, Box select) straight away. The arrow at the end of the row shows the others',
      'Sliders: the knob no longer covers the name beside it at its lowest setting, and the slider uses the room up to its number',
    ],
  },
  {
    version: '1.45',
    date: '7 Dec 2026',
    changes: [
      'Text can be long and have several lines. A new text is kept small enough to fit the canvas, and long lines wrap; switch either off with Fit canvas and Wrap under Size',
      'Start a new line in a text with Shift+Enter (Return on a phone). With more than one line, line them up left, center or right and set the line spacing',
      'A tap anywhere in a word picks it, also between its letters, and a double tap opens it for retyping without selecting it first',
      'A word keeps the color it was given on the canvas when it is retyped. Tapping a color with something selected no longer lets go of it',
      'On phones, pinch on a selected thing to make it bigger or smaller',
      'Small things show fewer dots: the dots that add a point and the side dots step aside sooner, and something tiny on screen only moves and turns until zoomed in',
      'One at a time: a Clear button in the bar at the bottom lets go of everything, and a tap on empty canvas ends it and goes back to the way of selecting from before',
      'Export: PDF added. Image sizes show after tapping PNG, and Copy SVG code is under the three dots beside Download SVG',
    ],
  },
  {
    version: '1.44',
    date: '7 Dec 2026',
    changes: [
      'LogoCircle no longer opens as an empty page after an update, as it could when coming back from PhotoCircle Mix. A new version now takes over by itself, and a browser left with the empty page comes right on its next visit',
      'The menu buttons between LogoCircle and PhotoCircle Mix always go, even when saving is slow or does not finish',
    ],
  },
  {
    version: '1.43',
    date: '7 Dec 2026',
    changes: [
      'Warped outlines have far fewer points: a bent circle has about eight to drag instead of dozens, still smooth, and warping it again adds few more',
      'Typing a number beside a slider on an iPhone no longer zooms the page, and the bars are back in place when the keyboard closes',
      'On phones, the folded Color button is a rounded square',
    ],
  },
  {
    version: '1.42',
    date: '7 Dec 2026',
    changes: ['On phones, folded colors are one button named Color, in the middle of the left edge. Drag it up or down to move it; it stays where it is left'],
  },
  {
    version: '1.41',
    date: '6 Dec 2026',
    changes: [
      'PhotoCircle Mix desktop app 0.3.1: Fine cut-out is the default way to cut out once it is downloaded, unless another way is picked in Settings. BEN3 stays an option, used only when picked',
    ],
  },
  {
    version: '1.40',
    date: '6 Dec 2026',
    changes: [
      'Warp bends outlines and colored shapes: pick them, then Warp (next to Flip, in More on phones, or in the right-click menu). Drag any of the nine points: the corners tilt in perspective, the others bend. Fills that follow outlines bend with them. Each drag is one undo; Reset puts it back as it was',
    ],
  },
  {
    version: '1.39',
    date: '6 Dec 2026',
    changes: [
      'PhotoCircle Mix: Warp (W) bends the picked layer. Drag any of the nine points: the corners tilt it in perspective, the others bend it. Apply makes the bend; Warp again picks up where it left off, and Reset makes the layer flat again. Text and shapes become pictures once warped',
      'PhotoCircle Mix: text, shapes and borders can have no color. A shape or text with no color shows only its border (it keeps its old color as the border if it had none), and taking the border off fills it again',
    ],
  },
  {
    version: '1.38',
    date: '6 Dec 2026',
    changes: [
      'The pointer shows what a drag will do: a two-way arrow over a corner or side that resizes (turned with the shape), a turning arrow over the rotate handle, and a move arrow over the picked layer in PhotoCircle Mix. In Mix this also covers the Crop and Canvas size boxes',
    ],
  },
  {
    version: '1.37',
    date: '6 Dec 2026',
    changes: [
      'When LogoCircle or PhotoCircle Mix hits a problem while starting, it says so instead of showing a blank, dark page. Reload tries again; Open a blank logo, or Go to the start screen in Mix, starts without the work that was open (it stays saved)',
      'When the page itself does not load, a note says so. In LogoCircle, Load a fresh copy throws away the offline copy and fetches the current one',
    ],
  },
  {
    version: '1.36',
    date: '6 Dec 2026',
    changes: ['PhotoCircle Mix desktop app 0.3: BEN3 is a fourth way to cut out. It keeps thin parts like spokes and stray hair, and needs about 3 GB of free memory'],
  },
  {
    version: '1.35',
    date: '6 Dec 2026',
    changes: ['The default design on a first visit is kept when the page is reloaded before any change'],
  },
  {
    version: '1.34',
    date: '5 Dec 2026',
    changes: ['On the default design, Reset to default in the ⋯ menu becomes Clear canvas. Undo brings the design back'],
  },
  {
    version: '1.33',
    date: '3 Dec 2026',
    changes: [
      "PhotoCircle Mix's address is now mix.kurolight.dev. photo., photos. and photocircle.kurolight.dev lead there",
      'Mixes saved at photo.kurolight.dev are not carried over to the new address',
    ],
  },
  {
    version: '1.32',
    date: '3 Dec 2026',
    changes: [
      'PhotoCircle Mix on a wide screen: the tool in hand sits above the dock again, and the column down the left is for the picked layer. It shows a small picture of the layer with its size, its own settings (text, shape, background color) all in view, and what can be done to it. With nothing picked it shows the canvas size',
      'The column can be hidden for more room, and shown again, with the button beside My mixes. The choice is kept',
      'The mode in hand is named just above the middle of the dock',
      'The dock has one Add button again. Move, Pan and Select keep a button each',
      'photos.kurolight.dev leads to PhotoCircle Mix too',
    ],
  },
  {
    version: '1.31',
    date: '3 Dec 2026',
    changes: [
      'PhotoCircle Mix: Add › Background puts one color over the whole canvas, under everything. A click on the picture never picks it, so it cannot be moved by accident; pick it in the layers list to change its color or move it up or down the stack',
      'The first screen offers Background color in place of Add text, and starting from a background or a logo asks for the size first: Square, Portrait, Story, Wide, Photo, or any size typed',
      'New mix in My mixes shows those same choices instead of going straight to the file picker',
    ],
  },
  {
    version: '1.30',
    date: '3 Dec 2026',
    changes: [
      'PhotoCircle Mix on a wide screen: the tool in hand has a column down the left with every setting in view (all fonts, colors and sliders at once, each under its name) instead of a cramped strip above the dock',
      'A picked photo or logo lists what can be done to it in that column: duplicate, merge, flip, turn, order, hide, delete',
      'The dock has a button each for Move, Pan and Select, and for Photo, Text, Shape and Logo, when there is room. The name of the mode in hand sits at the bottom left',
      'Move from anywhere (right-click a layer, or its panel): a drag anywhere on the picture moves the picked layer, so a finger or pointer need not cover it. Escape or Stop ends it',
      'Crop: click the size to type it, and everything outside the box is greyed out, not just the layer',
      'Back, Done, Apply and Cancel are full-size buttons with words. Back no longer looks like the arrow that slides a row',
      'Lists from the dock no longer show scroll bars, and a button that is on no longer flashes when pressed',
    ],
  },
  {
    version: '1.29',
    date: '3 Dec 2026',
    changes: [
      'PhotoCircle Mix has its own address: photo.kurolight.dev. LogoCircle stays at logo.kurolight.dev, and the old /photo link leads to the new one',
      'mix., photocircle. and logocircle.kurolight.dev work too',
      'Each address keeps its own saved work. Mix still offers the logos saved in LogoCircle, and light or dark is one choice for both',
      "Mix's address stays clean (no ?v=main), and Settings is the last row of its menu, as in LogoCircle",
    ],
  },
  {
    version: '1.28',
    date: '3 Dec 2026',
    changes: [
      'Advanced: G2 smooth corner. A rounded square or polygon can ease into each corner, the way an app icon does, instead of turning into a circle at once',
      'Both apps: panels, menus and buttons have smooth corners in browsers that can draw them (Chrome and Edge today, and the desktop app). Others look as before',
      'Menus with a mouse: moving diagonally from a heading to its side list no longer flips to the rows crossed on the way',
    ],
  },
  {
    version: '1.27',
    date: '2 Dec 2026',
    changes: [
      'PhotoCircle Mix, Undo: inside a tool it takes back what was done there, one change at a time, and stops where the tool was picked up. Outside, a whole stay in a tool is one step',
      'More and the right-click menu have Undo one step, for the plain step-by-step Undo',
      'Crop only crops when Apply is pressed. Reset brings the layer back as it was before any crop',
      'Merge puts the new layer where the layer picked to merge with was',
      'Text and shapes: the setting buttons share the whole row. Colors are a grid of large dots, a border picks its color the same way, and the fonts pull up into a grid to see many at once',
    ],
  },
  {
    version: '1.26',
    date: '2 Dec 2026',
    changes: [
      'PhotoCircle Mix: Move only moves the layer that is picked; tap another layer to pick it. Select picks without moving, and the mode button flips between Pan and the mode before it',
      'On a phone a tool takes the place of the bar of tools, so the picture has more room. Done brings the bar back, and Settings can keep it there. Move and Pan are beside the layers, and Pan works inside a tool',
      'In a tool, the checkerboard button beside the layers shows the picked layer on its own or with the rest of the picture',
      'A phone on its side: panels stay on the screen, and the picture gets the room beside them',
      'Hold a finger on the picture, a layer or a tool for its menu. Long menus are short now: the rest folds out',
      'Crop trims the picked layer. Canvas size, in More, trims or resizes the whole picture: drag the corners or type a size',
      'Layers: drag one up or down the strip to reorder. Merge makes two layers one: the screen dims and you pick the layer to merge with',
      'Text and shapes can have a border, with its own color and a thickness in pixels. Their settings (font, color, border, lining up) each sit behind a button, so the panel stays small',
      'Fill has a Smart way (tap a thing to remove it), and the brush in Cut has a feather',
      'Short rows of choices show a page at a time on same-size buttons: swipe, or use the arrows. Long ones, like the fonts, still slide, with an arrow on the side that has more. Settings can make them all slide. Shapes are shown as shapes',
      'Smaller panels, with a plus for Keep and a minus for Remove, and short hints that name the tool in hand',
      'The knob that turns a layer no longer looks like the corners that resize it, in LogoCircle too',
      'Less in the way: Redo only shows when there is something to redo, Add and More lose their small arrows, and tips are shorter',
      'Save picture starts at 100% quality',
    ],
  },
  {
    version: '1.25',
    date: '2 Dec 2026',
    changes: [
      'PhotoCircle Mix has a desktop app for Windows, macOS and Linux. Settings has the link',
      'In the app the downloaded tools run several times faster, and there is a finer cut-out',
      'The app can also make, change, fill and cut out by words, with models you choose to download',
      'The privacy and terms page covers optional downloads and pictures made by a model',
    ],
  },
  {
    version: '1.24',
    date: '30 Nov 2026',
    changes: [
      'PhotoCircle Mix, Settings: two better tools to download. Select subject finds the subject of any photo in one click; Smart fill rebuilds what was behind the thing you remove',
      'They run on your device like everything else, and are used once you pick them under How tools work',
      'On a phone held sideways, panels in the middle of the screen stay on it',
    ],
  },
  {
    version: '1.23',
    date: '30 Nov 2026',
    changes: [
      'PhotoCircle Mix has Standard and Advanced modes, like LogoCircle: Standard keeps to the essentials',
      'Add: text (in LogoCircle’s fonts), shapes, photos and logos',
      'Cut out: Auto finds the subject in one click; Smart brush has a size and a cleaner look; in Advanced, Snap pulls an edge onto the photo',
      'Adjust: Clarity, Auto fix, Match colors (a cut-out takes on the tone of what is under it) and three more looks',
      'Crop: Straighten; in Advanced, Expand makes a photo bigger and fills in the new edges',
      'Long rows of choices page sideways with arrows; no limit on layers; shorter tips',
      'Advanced: project files keep a mix for good. Settings picks how tools work. Versions A and B moved to links there',
    ],
  },
  {
    version: '1.22',
    date: '30 Nov 2026',
    changes: [
      'Photo Mix is now PhotoCircle Mix, and it is in the LogoCircle menu in Classic mode too',
      'A new main version: Move (with Pan and Select), Fill, Cut out, Adjust (Looks are inside), Blend, Crop and More on the bar; right-click menus; more hover tips',
      'Cut out: Smart brush and Smart lasso, with what was found shown in green or red; Review first to check before it applies; removed parts in red or faded; softness belongs to the brush',
      'Fill shows exactly what it will remove, and can wait until you press Fill',
      'My mixes goes back to the photo you were on. The earlier versions A and B are still there to compare',
    ],
  },
  {
    version: '1.21',
    date: '30 Nov 2026',
    changes: [
      'A small label at the top says what is selected: an outline (and which), a colored shape (and its color), text, a photo, a group, or a mix',
      'Modes that change what a tap does show there too, like Selecting, One at a time or Move points; tap the label to end the mode',
      'Paste here is in every right-click and press-and-hold menu, and pastes right where the menu was opened',
      'Phones: Options keeps the flips together under Flip, and has Order (bring forward, send back) for colored shapes',
    ],
  },
  {
    version: '1.20',
    date: '29 Nov 2026',
    changes: [
      'Photo Mix (experimental), in the LogoCircle menu in Advanced mode: cut things out of photos, stack them, give them a look, remove what you don’t want, and put your logos in',
      'The smart cut-out runs on your device; photos are never uploaded',
      'Two versions to compare, with an A/B switch at the top',
    ],
  },
  {
    version: '1.19',
    date: '28 Nov 2026',
    changes: ['See what will move: hovering something shows the outlines a drag would move', 'A selected colored piece shows the outlines it moves with, and its box goes around all of them'],
  },
  {
    version: '1.18',
    date: '28 Nov 2026',
    changes: ['Phones: the LogoCircle menu drops down from the top, under its button; swipe it up to close'],
  },
  {
    version: '1.17',
    date: '25 Nov 2026',
    changes: [
      'Text color Outline now brings the letters in as outlines: color them in, cut them, or make them thicker',
      'Coloring a whole outlined word leaves the holes in its letters open',
      'Grouped outlines stay grouped when you color something',
    ],
  },
  {
    version: '1.16',
    date: '25 Nov 2026',
    changes: ['Text color: Outline only, for letters with no fill, just their outline'],
  },
  {
    version: '1.15',
    date: '24 Nov 2026',
    changes: ['Drag a project file onto the canvas to open it', 'Open project file is in the LogoCircle menu in Classic mode too'],
  },
  {
    version: '1.14',
    date: '24 Nov 2026',
    changes: ['Pasting a copied shape no longer also pastes an image from the clipboard: whichever was copied last goes in'],
  },
  {
    version: '1.13',
    date: '24 Nov 2026',
    changes: [
      'Borders around text: width, color, or hollow letters; also for anything selected',
      'Paper Mono starts in Semibold',
      'Flip, Flip upside down and Mirror copy share one list in the bar',
      'Lists in the bar show with a short animation again; the last one goes at once',
      'The LogoCircle menu stays compact on big screens',
    ],
  },
  {
    version: '1.12',
    date: '24 Nov 2026',
    changes: [
      'Move points: corners and points come before resizing, so covered corners can be dragged',
      'Right-click a corner: Move corner',
      'Select: hover Move for Normal or Move points; clicking Move or Selection picks the usual one',
      'Setting to hide the dots that add a point',
    ],
  },
  {
    version: '1.11',
    date: '24 Nov 2026',
    changes: [
      'Side panels are wider on big screens',
      'The text panel shows a preview again, as well as the word on the canvas',
      'The help popover lists the steps, with a picture beside them',
      'Version number and this list of changes, in the LogoCircle menu',
    ],
  },
  {
    version: '1.10',
    date: '24 Nov 2026',
    changes: [
      'Phones: text shows on the canvas while you type',
      'Polygons and triangles: small dots on each side to add a point',
      'Select: Box, Lasso and One at a time under Selection',
      'Paper Mono in Light to Extra bold',
      'The press-and-hold menu always fits the screen',
    ],
  },
  {
    version: '1.09',
    date: '24 Nov 2026',
    changes: [
      'Repeat: same spacing, or a pattern in a row, around a circle or in a grid',
      'Round off where two lines cross or meet',
      'Lines can be turned with a knob, and thick lines can end flat',
      'Move, in the right-click menu: just move and turn small things',
      'Right-click menus group related choices',
      'A new starting design',
    ],
  },
  {
    version: '1.08',
    date: '24 Nov 2026',
    changes: [
      'Desktop: open the bar out with the tab at its end, and pin the tools you use',
      'Desktop: text shows on the canvas while you type',
      'Font settings: weights, italics and font features such as ligatures',
      'Side panels can be dragged wider',
      'A short animation in the Guide, and plainer wording throughout',
    ],
  },
  {
    version: '1.07',
    date: '24 Nov 2026',
    changes: ['Mirror copy: copy across a line', 'One at a time adds to the selection with each tap', 'Setting: hold and drag to pick from a list'],
  },
  {
    version: '1.06',
    date: '24 Nov 2026',
    changes: ['Paper Mono font', 'A new color picker', 'Stretch polygons by their sides', 'Sticky points', 'Import SVG', 'Privacy and terms page'],
  },
  {
    version: '1.05',
    date: '24 Nov 2026',
    changes: ['Photo settings show when a photo is added', 'Frame size', 'Color sets', 'Guide and Examples from the question mark'],
  },
  {
    version: '1.04',
    date: '24 Nov 2026',
    changes: ['A layout for phones on their side', 'Background color under More'],
  },
  {
    version: '1.03',
    date: '24 Nov 2026',
    changes: ['Cut menu, and removed pieces can be brought back', 'Text panel on phones in pages: Font, Color, Size'],
  },
  {
    version: '1.02',
    date: '24 Nov 2026',
    changes: ['Settings: layout, appearance, mouse buttons and keyboard shortcuts', 'Phone layout with the colors down the side', 'Cut by tapping a segment', 'Round one corner at a time'],
  },
  {
    version: '1.01',
    date: '24 Nov 2026',
    changes: ['Tools grouped in the bar', 'Cut, Draw and Brush', 'Rounded corners and thick outlines', 'Right-click menus'],
  },
  {
    version: '1.00',
    date: '24 Nov 2026',
    changes: [
      'Draw outlines, then color the areas between them',
      'Words in bundled fonts',
      'Trace over a photo',
      'Classic and Advanced modes',
      'My logos and examples',
      'Export SVG and PNG; works offline',
    ],
  },
];

export const VERSION = CHANGELOG[0]!.version;
