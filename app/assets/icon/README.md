# Skill Issue app icon

## The mark

A measured limb, the reference limb it should have matched, and the joint they pivot
on. The gap between limb and joint makes the pair read as an exclamation mark, which
is the app's name; the 34-degree spread between the two limbs is the thing the
pipeline actually reports. Telestrator yellow `#FFD447` is the same colour the
workers draw skeletons in (`app/theme.ts`), so the icon and the app's annotations
mean one thing.

## Files

| File | Role |
| --- | --- |
| `background.svg` | Background layer for Icon Composer. Full-bleed, opaque, no content |
| `foreground-reference.svg` | Foreground layer 1 — the ghosted reference limb |
| `foreground-limb.svg` | Foreground layer 2 — the measured limb and its joint |
| `icon.svg` / `icon.png` | The three layers flattened. Default appearance |
| `icon-dark.svg` / `icon-dark.png` | Dark appearance. Same features, subdued |
| `icon-tinted.svg` / `icon-tinted.png` | Greyscale source the system recolours |
| `adaptive-foreground.svg` / `.png` | Android adaptive foreground, transparent |
| `favicon.png` | 48 px web favicon |

The SVGs are the source. Regenerate the PNGs after editing one:

```
cd app/assets/icon
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
for n in icon icon-dark icon-tinted adaptive-foreground; do
  "$CHROME" --headless --disable-gpu --hide-scrollbars \
    --default-background-color=00000000 --window-size=1024,1024 \
    --screenshot="$PWD/$n.png" "$PWD/$n.svg"
done
"$CHROME" --headless --disable-gpu --default-background-color=00000000 \
  --window-size=48,48 --screenshot="$PWD/favicon.png" "$PWD/icon.svg"
```

## Geometry

On the 1024 canvas: limb from `(472, 300)` to `(472, 568)`, stroke 116, round caps;
joint at `(472, 720)` r 62; reference limb is the same capsule spanning `y 392–660`,
rotated 34 degrees about the joint. The mark sits 40 px left of centre on purpose —
the reference limb carries visual mass to the right, so the pair reads centred only
when the yellow limb does not. `StudioHeader.tsx` redraws this same geometry at
34 px using the same numbers times `34/1024`.

## Following Apple's guidance

- Layers, not a flat image, so the system can apply Liquid Glass specular
  highlights and refraction (`app-icons.md › Layer design`).
- No baked shadows, glows, or bevels. The system draws those, dynamically, and a
  static one fights them (`app-icons.md › Visual effects`).
- Filled, overlapping shapes with hard edges; opacity varied between foreground
  layers for depth (`app-icons.md › Design`).
- No text and no UI replica. The exclamation reading comes from the shapes.
- Square, unmasked, content centred — the system applies the rounded corners.
- Dark and tinted are the light icon's features in a subdued palette, not a
  different drawing (`app-icons.md › Appearances`).
- `#FFD447` on the background's darkest stop `#0D1B2F` is 12.2:1; on its lightest
  stop `#2B5FD8` it is 4.0:1, above the 3:1 floor for non-text.

## Feeding Icon Composer

Import `background.svg`, `foreground-reference.svg`, and `foreground-limb.svg` as
three layers, in that order, then annotate the dark and tinted appearances there
rather than shipping the flattened variants. The flattened PNGs exist because Expo's
config takes single images; an Xcode-native build should prefer the `.icon` bundle
Icon Composer exports.
