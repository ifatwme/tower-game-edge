# Player guide

## Getting started

Pick a public name (3–16 letters, digits, spaces, `.`, `-` or `_`). It is shown on the leaderboards and
remembered by your browser; if you clear its cookies you will need a new name. **Forget me** on the
title screen deletes your name and all your records.

## Modes

- **Classic**: build as high as you can. You have three blocks to lose; a collapse ends the run at once.
- **Daily skyline**: 25 floors with the same swings and wind for everyone that day (UTC).

## Building

1. A floor swings under the crane. Press <kbd>Space</kbd>, click or tap to release it.
2. It keeps the crane's velocity and flies in an arc. Releasing as it passes over the tower lands it past
   the centre; release a little early.
3. It lands, may slide a little, and settles. Within 6 cm of the floor below is **Perfect**; perfects in
   a row build a combo.
4. The **stability** meter shows how close the tower's centre of mass is to the edge of its support.
   When a lean builds up, land the next floors slightly to the other side to bring it back.

## Getting harder

- The rope gets shorter: the swing becomes faster.
- The swing gets wider.
- From floor 6, wind pushes the hanging and the falling floor (the wind indicator shows direction and
  strength).
- From floor 8, the trolley also travels slowly along the jib: wait for the moment both line up.

## Materials

| Floor | Effect |
|---|---|
| Standard | — |
| Glass atrium | light; 1.5× points |
| Concrete core | heavy: pulls the centre of mass further when off-centre |
| Roof garden (every 10th) | +100 points |

## Scoring

Each placed floor scores 20–100 points by precision, plus 25 per combo step (up to 8), plus 5 per five
floors of height. With **Edge assist** (landing prediction) runs score half and are not ranked.

## Controls

| Key | Action |
|---|---|
| <kbd>Space</kbd> / <kbd>Enter</kbd>, click, tap | release / start |
| <kbd>Q</kbd> <kbd>E</kbd>, drag | orbit the camera |
| mouse wheel | zoom |
| <kbd>1</kbd> <kbd>2</kbd> | Classic / Daily on the title screen |
| <kbd>N</kbd> | cycle simulated network distance |
| <kbd>L</kbd> | lag compensation on/off |
| <kbd>M</kbd> | sound on/off |
| <kbd>H</kbd> | help |

## The edge panel

The panel at the top right shows the edge node you play on and what it measures right now: round trip,
time from your release to the edge's confirmation (with the rewind it applied), physics step time and
the stream you receive. **Node live** opens node-wide numbers.

Try the network buttons: **+80 ms** and **+240 ms** add simulated distance. With lag compensation on,
the game still feels right; switch it off and your releases land late, which is exactly what a distant
server does to a timing game.
