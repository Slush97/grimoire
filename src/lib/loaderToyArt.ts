// Points on the 1000 by 987 bake. The planchette's window sits above and to the left of its centre.
export type Point = readonly [number, number];
export type Box = readonly [number, number, number, number];
export const RADIO: Box = [277, 133, 112, 76];
export const CANDLE: Box = [296, 5, 48, 128];
export const LATCH: Box = [143, 508, 59, 79];
export const KNOBS: Point[] = [[419, 637], [479, 643], [548, 648], [610, 655]];
// Cut into each round knob face, in the plane of the bezel.
export const ENGRAVINGS = [
  'M0 6Q-4 3 -10 4V-8Q-4 -9 0 -6Q4 -9 10 -8V4Q4 3 0 6M0 -6V6',
  'M4 -8L-6 0L4 8Z', 'M-4 -8L6 0L-4 8Z',
  'M-9 0Q-4 -14 0 0T9 0',
];
export const OUIJA_YES: Point = [737, 719], OUIJA_NO: Point = [884, 733];
export const WINDOW: Point = [786, 756];
export const MUG_RIM = 'M126 687 Q134 664 174 660 Q203 657 219 671 Q201 697 161 698 Q139 699 126 687Z';
export const SPEAKER_GRILLE: Box = [407, 528, 230, 78];

// The chamber stencil. The three bands share a cut, leaving two even slivers of icing.
export const CAKE = {
  frame: 'M2 2H98V98H2Z',
  crust: 'M23 32L14 36V75C14 83 26 87 39 87M14 36C17 43 29 46 41 46L86 26L49 27',
  layer: 'M41 49L87 28V38.5L41 59.5Z',
  icing: 'M26 27Q18 30 26 39Q24 32 26 27M27 36Q32 47 42 40Q33 41 27 36M47 29Q55 36 44 39Q62 37 51 29Z',
  stem: 'M39 25C42 20 51 19 42 11',
  shine: 'M30 30Q30 24 36 25Q32 26 32 30Z',
};

// Eliott's pond pike. Each run is a solid strip of pixels, with a full ink silhouette
// underneath so the spots and fin stripes stay sharp on the tilted glass.
function pixels(rows: string[], pattern: RegExp) {
  return rows.flatMap((row, y) => [...row.matchAll(pattern)].map(({ index, 0: run }) =>
    `M${index} ${y}h${run.length}v1h-${run.length}Z`)).join('');
}

const PIKE_BODY = [
  '                                                ###',
  '                                               #+++#',
  '                                              #+++++#',
  '                                             #++#+++#',
  '                      ################      #++#++#++#',
  '                  #######################  #++#++#+++#',
  '               ############################++#++#++#+#',
  '             ##########+..+###+..+##############++#++#',
  '           #############++#####+++####..+#########++#',
  '          ####....##++####...#######################',
  ' #####   ####..###.#+++###########++..+#####+.+######',
  '#++++########.####.#++++#####...########...##############',
  '#..+++++#####.####.#+..++######################..########',
  ' #...++++++##.###..#@+++++..+####...######..#######..##+#',
  '  #.....++++##....#@@@++..++++++...++...++..####..####++#',
  '   #.........#####@@@..++++++..++++++++++++..+++..++++..#',
  '    ###...........@@..++##++++++++..++++..++++++++....##',
  '       ###...........++#++##..++++..+..++++..++....####',
  '          #..........+#+++++#.....++++++..+++....###',
  '           ##.........#+##+++#..................##',
  '             ##........#++##+#................#++##',
  '               ##.......##+++#..............##+#+++#',
  '                 ###......###.............###+#++#+#',
  '                    ##.................###  #++##++#',
  '                     #+#+##############      #++++#',
  '                     #++#++#                  ####',
  '                      #++#++#',
  '                       #++++#',
  '                        ####',
];
const PIKE_TAIL = [
  '       ###',
  '      #++#',
  '    ##+++#',
  '   #+++#+#',
  '  #+++#++#',
  ' #++##+++#',
  ' #+#++++#',
  ' #++++#+#',
  '#+++##+#',
  '#+##+++#',
  '##++++#',
  '######',
  '##++++#',
  '#+##+++#',
  ' #++##+#',
  '  #+++#+#',
  ' #+#++++#',
  ' #++##+++#',
  '  #+++#++#',
  '   #+++#+#',
  '    ##+++#',
  '      #++#',
  '       ###',
];
export const PIKE = {
  body: pixels(PIKE_BODY, /\S+/g),
  scales: pixels(PIKE_BODY, /\++/g),
  spots: pixels(PIKE_BODY, /\.+/g),
  cheek: pixels(PIKE_BODY, /@+/g),
  tail: pixels(PIKE_TAIL, /\S+/g),
  stripes: pixels(PIKE_TAIL, /\++/g),
  bubble: 'M-1 -3H2V-2H3V-1H4V2H3V3H2V4H-1V3H-2V2H-3V-1H-2V-2H-1Z',
  pearl: 'M-1 -2H2V-1H3V2H2V3H-1V2H-2V-1H-1Z',
};

// A row of ink is a row of separate phosphor squares. Keep even the moving silhouettes on this grid.
function dots(cells: number[][]) {
  return cells.map(([x, y]) => `M${(x + .07).toFixed(2)} ${(y + .07).toFixed(2)}h.86v.86h-.86z`).join('');
}

function sprite(...rows: string[]) {
  return dots(rows.flatMap((row, y) => [...row].flatMap((dot, x) => dot === '#' ? [[x, y]] : [])));
}

export const FROG = {
  sit: sprite('  ###   ###', ' #   # #   #', ' # # ### # #', ' ###########', '#           #', ' #  ####  ##', '###      ####', '# ##    ##  #', ' ####  #####', '### ####  ###'),
  blink: sprite('  ###   ###', ' ##### #####', ' #   ###   #', ' ###########', '#           #', ' #  ####  ##', '###      ####', '# ##    ##  #', ' ####  #####', '### ####  ###'),
  jump: sprite('  ###   ###', ' # # ### # #', ' ###########', ' #         #', '# # ##### # #', '  ##     ##', '  #########', '   ##   ##', '  ##     ##', ' ##       ##', '##         ##'),
  eyes: sprite('  ###   ###', ' ## #   # ##', ' ####   ####'),
};
export const REJUV = {
  crystal: sprite('     #', '    ###', '   ## ##', '  ##  ###', ' ##   ####', '###########', ' ##   ####', '  ##  ###', '   ## ##', '    ###', '     #'),
  fist: sprite('  ## ##', '##  #  ##', '#  #  # #', '#########', '#   ##  #', ' ###   ##', '  ######', '  #    #', '  ######'),
  shards: dots(Array.from({ length: 22 }, (_, i) => [Math.cos(i * 2.4) * (6 + i % 6), Math.sin(i * 2.4) * (5 + i % 4)])),
};
export const BLACK_HOLE = {
  ring: dots(Array.from({ length: 54 }, (_, i) => [Math.cos(i * Math.PI / 27) * 10, Math.sin(i * Math.PI / 27) * 10])),
  spiral: dots(Array.from({ length: 36 }, (_, i) => [Math.cos(i * .31) * (6 + i * .36), Math.sin(i * .31) * (6 + i * .36)])),
};
export const HOOK = {
  barb: sprite('    ##', '   #  #', '    ##', '    ##', '    ##', '    ##', '    ##   #', '    ##  ##', '    ## ###', '     ####'),
  mouse: sprite('#', '##', '###', '####', '#####', '######', '###', '# ##', '   ##'),
};
export const PENTAGRAM_ARROW = sprite(
  '                     #',
  '                     #',
  '                    # #',
  '    #               # #',
  '   ##         ###############',
  '  ###          ##  #   #  ##',
  ' ###########     # #   # #',
  '  ###             ##   ##',
  '   ##             # ##  #',
  '    #            #  # #  #',
  '                 # #   # #',
  '                ###     ###',
  '                #         #',
);
export const JAM = sprite('#', ' #', '  #', '', '####', '', '  #', ' #', '#');
export const SNOWFLAKE = sprite('#  #  #', ' # # #', '  ###', '#######', '  ###', ' # # #', '#  #  #');
export const FROST = dots(Array.from({ length: 65 }, (_, i) => [
  173 + Math.cos(i * .3) * (45 + i % 6), 678 + Math.sin(i * .3) * 18 - Math.cos(i * .3) * 7 + i % 4,
]));

// The egg that "yoshi" puts on the screen, in the screen's own dots: a nod to the game's lead developer,
// who goes by that name. It is our own drawing of a spotted egg, and it is all the nod there is.
/** The egg's left and right edge in each row of its grid, from the top one. */
const EGG_EDGES = [[5, 7], [4, 8], [3, 9], [2, 10], [2, 10], [1, 11], [1, 11], [0, 12], [0, 12], [0, 12], [0, 12], [0, 12], [1, 11], [1, 11], [2, 10], [4, 8]];
/** Its spots: the middle of each and how far it reaches, in cells. */
const EGG_SPOTS = [[4.5, 4.6, 1.6], [9.4, 6.2, 1.3], [3.3, 10.7, 1.4], [8.7, 11.7, 1.7]];
/** The row its shell cracks along, column by column: a zigzag. */
const eggCrack = (column: number) => 7 + [1, 0, 1, 2][column % 4];

export const EGG = (() => {
  const columns = 13, rows = EGG_EDGES.length;
  const inside = (x: number, y: number) => y >= 0 && y < rows && x >= EGG_EDGES[y][0] && x <= EGG_EDGES[y][1];
  const top: number[][] = [], bottom: number[][] = [], crack: number[][] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      if (!inside(x, y)) continue;
      const shell = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      const spot = EGG_SPOTS.some(([spotX, spotY, reach]) => Math.hypot(x + 0.5 - spotX, y + 0.5 - spotY) <= reach);
      if (shell || spot) (y < eggCrack(x) ? top : bottom).push([x, y]);
      else if (y === eggCrack(x)) crack.push([x, y]);
    }
  }
  return {
    columns, rows, top: dots(top), bottom: dots(bottom), crack: dots(crack),
    /** What flies out when it opens: a few dots to either side of the crack, outside its grid. */
    sparks: dots([[-3, 5], [-2, 2], [-4, 8], [14, 3], [15, 6], [14, 9]]),
  };
})();


