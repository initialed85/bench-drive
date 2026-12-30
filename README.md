# bench-drive

A tiny isometric three.js driving toy. You drive a little car around a procedurally
generated wilderness: fbm hills, ridged rim mountains, a carved canyon with a river,
flooded basins as lakes, scattered pines and boulders. New seed = new world.

## Run

Any static server (ES modules + import maps need `http://`, not `file://`):

```sh
python3 -m http.server 8123
# open http://localhost:8123
```

three.js r160 loads from unpkg via an import map — you need internet on first load.

### URL params

| param | effect |
| --- | --- |
| `?seed=<n>` | reproduce a specific world |
| `?debug=1` | live telemetry (car y/speed, cam pos, scene tris) in the corner tag |
| `?elev=<deg>` | camera elevation; default 35.264 = true isometric. Drop to ~10 and the sky enters frame |
| `?sunel=<deg>` / `?sunaz=<deg>` | sun position; e.g. `?elev=8&sunel=2&sunaz=225` frames the sun for flare/god-ray posters |
| `?rays=0` | start with god rays off |

Note: a true isometric camera looks ~35° down, so the sky disc is geometrically
out of frame — the flare/rays/sky-glow still shape the lighting and rake in from
above; use `elev` if you want the full poster shot.

## Controls

| key | action |
| --- | --- |
| ↑ / ↓ | throttle / brake–reverse (WASD works too) |
| ← / → | steer |
| space | handbrake |
| mouse wheel | zoom |
| R | regenerate world (new seed) |
| G | toggle god rays |
| M | toggle engine sound |
| H | hide HUD |

Deep water acts as a soft wall; shallows just slow you right down and kick up spray.

## The graphics checklist

- isometric chase camera (fixed 45°/35.26° azimuth-elevation rig, hill-clipping aware)
- PCF soft shadow-mapped sun that follows the car (texel-snapped frustum)
- `Sky` shader + PMREM environment map generated from it → real IBL reflections
  on the car's paint/chrome/glass (metalness/roughness PBR)
- `Water` reflective shader with procedural ripple normal map (no external assets)
- lens flare on the sun (canvas-generated textures, parallax ghosts)
- drifting billboard clouds
- exponential-ish distance fog matched to the sky haze
- ACES tone mapping + UnrealBloom
- custom occlusion-aware god-ray pass: quarter-res silhouette mask rendered each
  frame, radially blurred toward the sun's screen position, added over the scene
- low-poly faceted terrain with per-face biome colours (sand/grass/rock/snow,
  terracotta banding inside the canyon), instanced trees & rocks
- wheel dust/spray particle system (custom points shader), arcade car physics with
  slope-aligned pitch/roll, tiny WebAudio engine hum

## Layout

- `index.html` — import map, HUD, boot/fatal-error overlays
- `src/main.js` — everything else (~900 lines, sectioned)

Debug handle: `window.__bench` exposes scene/camera/car/heightAt for console play.
