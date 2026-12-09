# arch-mcp

Lets AI coding agents (Claude Code, Antigravity, Cursor, and other MCP or shell-capable agents) create **Arch graphing-calculator save files**, the way GeoGebra tooling lets them create `.ggb` files.

The agent writes a short **scene script**: one Arch expression per line, plus styling options. This tool runs the script in the **real Arch engine** (your `index.html`, in headless Chrome, offline) through Arch's own Agent API, exports the save file with Arch's own exporter, reloads the file in a fresh page to prove it opens identically, and reports back:

- per-line errors in Arch's words (with English translations), plus checks Arch itself doesn't do (unknown object names, silently renamed duplicates, auto-created variables, and lines Arch would quietly keep as text notes);
- every object with its computed value (coordinates, equations, measurements);
- a screenshot of the file as a user will see it after opening it.

It can also **convert SVG drawings into Arch files** (`svg2arch`, or the `arch_svg` MCP tool): every shape of the picture becomes a filled polygon, drawn exactly and stacked in the SVG's painting order (or, for older Arch, an inequality traced with an exact outline). See [SVG drawings](#svg-drawings-svg2arch). Animated SMIL/CSS SVGs can be sampled into Arch frame playback with `svg2arch-anim` or `arch_svg_animation`; see [Animated SVGs](#animated-svgs-svg2arch-anim).

It can also **import 3D models** (glTF/GLB, OBJ, STL, PLY; `mesh2arch`, the `arch_mesh` MCP tool, or `@mesh` lines in a script) as a WebGL mesh, which Arch 2.0.09 draws in its 3D view with the model's colours. See [3D models](#3d-models-mesh2arch-and-mesh).

Why not have the AI write the save JSON directly? Arch's loader trusts parser-computed fields (`plotType`, `processedExpr`, `geometryType`, dependency names, ...). Getting those right means reimplementing Arch's parser, so a hand-written file breaks silently.

## Setup

Requires Node 18+ and Google Chrome (or Edge or Chromium).

```sh
git clone https://github.com/ArchMaths/arch-skills-mcp.git
cd arch-skills-mcp
npm install
npm test          # optional: about 2–3 min, drives the real Arch page
```

The commands below write `/path/to/arch-skills-mcp` for wherever you cloned it (run `pwd` inside the folder to get it).

If Chrome isn't installed: `npx playwright-core install chromium`, or set `ARCH_BROWSER_PATH` to a Chromium executable.

### Claude Code: the `arch-graph` skill (recommended)

Run this once inside the `arch-skills-mcp` folder:

```sh
npm run install-skill
```

It installs the skill at `~/.claude/skills/arch-graph/SKILL.md` (or `$CLAUDE_CONFIG_DIR/skills`), with this folder's absolute path filled in, so it works in every project. New sessions use it whenever you ask for an Arch graph; you can also type `/arch-graph`. Run it again after moving or updating this folder. `npm run install-skill -- --dir <project>/.claude/skills` installs it for one project instead.

The skill drives the CLI (below) instead of the MCP server, and uses far fewer tokens:

- It loads a ~2k-token summary instead of the ~5k-token guide, and reads the rest one topic at a time (`--guide geometry`).
- The script lives in a `.arch` file that Claude fixes with small edits, instead of resending the whole script on every check.
- Checks return text only. Claude looks at a screenshot when appearance matters, usually once, at half size (`--png-scale 0.5`, a quarter of the image tokens).
- The final build prints one line (`--brief`).

In a test session (build a triangle with its circumcircle and a moving point, fixing one mistake along the way), that came to about 3.5k tokens, against about 10.5k for the same steps through the MCP tools. Each CLI run starts Chrome, so a check takes about 3 s instead of about 1 s from the always-running MCP server.

### Claude Code: MCP server

To use the MCP tools instead (or as well), run this once inside the `arch-skills-mcp` folder:

```sh
claude mcp add arch --scope user -- node "$PWD/src/mcp.js"
```

### Antigravity (and other MCP clients)

Add this to the client's MCP server config. In Antigravity, that's the raw config under *Manage MCP Servers*:

```json
{
  "mcpServers": {
    "arch": {
      "command": "node",
      "args": ["/path/to/arch-skills-mcp/src/mcp.js"]
    }
  }
}
```

Use absolute `output_path`s in prompts when the client doesn't start servers in your project folder.

### Agents without MCP (shell only)

Put this in the project's `AGENTS.md` / `CLAUDE.md`:

```
To make Arch graphing-calculator files: run `node /path/to/arch-skills-mcp/src/cli.js --guide`
once to learn the scene-script format (or `--guide <topic>` for one part), write a .arch script, check it with
`node /path/to/arch-skills-mcp/src/cli.js --check scene.arch --png shot.png` (look at the PNG),
then build with `node /path/to/arch-skills-mcp/src/cli.js scene.arch -o scene.txt`.
Never write Arch save JSON by hand.
```

## MCP tools

| Tool | What it does |
|---|---|
| `arch_guide` | Script format, Arch syntax, the meaning of point-on-object parameters, and common pitfalls (`docs/GUIDE.md`). `section: "geometry"` (or a comma-separated list) returns only those topics; `full_reference: true` adds the full Chinese syntax manual. |
| `arch_check` | Runs a script (`script` text or `script_path`) and returns the report and screenshot, plus a second screenshot after test-running any `@script` (`script_preview: false` skips that). `screenshot_scale: 0.5` renders 640x400 screenshots; `brief: true` trims the object list. Writes nothing. |
| `arch_build` | Same, and writes the save file to `output_path` (only if there are no errors and the reload check passes). Optional `screenshot_path`; `brief: true` leaves out the object list. |
| `arch_decompile` | Turns an existing save file into a script, so agents can edit files people made by hand. A WebGL mesh in the file comes back as `@mesh <the save file>`. |
| `arch_svg` | Converts an SVG drawing (`svg_path` or `svg` text) into a save file at `output_path`, filling every shape with an exact polygon (or, with `polygons: false`, an inequality), and also writes the scene script beside it. Returns the conversion summary, the build report and a screenshot. Options: `tolerance`, `precision`, `gradient_steps`, `title`, `axes`, `polygons` (default true: polygon fills, Arch 2.0.09+; false: inequalities, Arch 2.0.05+), `outlines` (inequalities only), `flatten` (for Arch before 12202), `check`. `check: true` writes no save or implicit scene script; give `script_path` explicitly to export the script while checking. |
| `arch_svg_animation` | Converts an animated SVG (`svg_path` or `svg`) into frame-by-frame Arch playback. Required `duration`; optional `fps` (default 12), `start` (default 0), `max_frames` (default 120, maximum 600), plus static conversion/build options. Chrome is required. Users press Play manually in Arch. See [Animated SVGs](#animated-svgs-svg2arch-anim). |
| `arch_mesh` | Imports a 3D model (`mesh_path`: glTF/GLB, OBJ, STL, PLY or JSON) as a WebGL mesh into a save file at `output_path`, and writes the scene script (with an `@mesh` line) beside it. Options: `fit` (default 10), `scale`, `move`, `up`, `color`, `shade`, `opacity`, `title`, `check`. Returns the report (vertices, triangles) and a screenshot. See [3D models](#3d-models-mesh2arch-and-mesh). |

All five engine tools (`arch_check`, `arch_build`, `arch_svg`, `arch_svg_animation`, `arch_mesh`) accept `timeout_seconds` (positive seconds per engine step, default 30; fractional values allowed) and `lean` (default false: omit expanded function-call formulas for smaller saves; Arch reconstructs them on open). Lean mode still reload-verifies the result; it does not bypass validation.

## Scene scripts

```
@title Parabola tangents
y=x^2                         | ref=parab color=blue thickness=4
y=2                           | ref=level color=gray
point(K,0,-1)                 | color=red fixed
intersect(I,parab,level,1,2)  | color=green
tangent(t1,parab,K,1)         | color=orange
tangent(t2,parab,K,-1)        | color=orange
@view x=-4..4 y=-2..5
```

`ref=` gives a math curve a name that later lines can use. The tool substitutes Arch's real auto-number (`func1`, `eq2`, ...), which an AI can't predict. Other options: `color opacity thickness hidden dash label fixed fill fillOpacity min max step mode play frame` (`fill=` and `fillOpacity=` colour a `polygon`/`polyeq`, Arch 2.0.09+). Directives: `@title @view @set @style`. Dynamic styles are supported: `thickness="2+3*a"`, `opacity="0.3+0.5*a"`, `color=hsb(100*a,80,90)` (define `a` first). Static numbers still work, including `thickness=0`. `@set smartColorInversion=false` disables theme-adaptive colors in 2D.

`f(x)=x^2` creates a callable function and automatically adds its `y=f(x)` graph; do not create that graph twice. For explicit control, use `f(u)=u^2` then `y=f(x)`.

Parametric curves and surfaces can declare their own parameters and ranges (Arch build 12201 and later):

```
(cos(q),sin(q),q,0,2*pi*a)                                # curve; x=cos(q),y=sin(q){q,0,2*pi*a} is the same
surface(sin(u)*cos(v),sin(u)*sin(v),cos(u),u,0,pi,v,0,2*pi)   # sphere; (X,Y,Z,u,..,v,..) and x=..,y=..,z=..{u,..,v,..} too
@view 3d azimuth=35 elevation=20 center=0,0,1                 # center=x,y,z also moves the 3D box along z
```

Scripts can also use Arch's JavaScript and presentation features:

```
@operator clamp(v, lo, hi)        # JavaScript operator, usable in any expression
  return Math.min(hi, Math.max(lo, v));
@end
@text x=-4 y=3 size=0.4 | a = {value(a)}      # canvas text box; {value(..)} shows live values
@frames total=3 fps=1                         # frame-by-frame playback...
segment(s,L,R) | frame=2                      # ...this object only on frame 2
@script                                       # the global ArchScript program (user presses Run)
setInterval(() => arch.valuesetting('a', Math.random()), 500);
@end
```

Full details, including an `arch.*` API reference, are in [docs/GUIDE.md](docs/GUIDE.md). There are more examples in `examples/` (`js-frames-text.arch` uses all of the above, `parametric-surfaces.arch` the parametric forms), `examples/claude-chan/` is a detailed 3D figure built from parametric surfaces by a small generator script, and `examples/pelican/` is a smaller one: a pelican on a post that reads the same in light and dark mode.

CLI:

```sh
node src/cli.js examples/circle-motion.arch                 # writes examples/circle-motion.txt
node src/cli.js --check scene.arch --png shot.png           # validate + screenshot, no file
node src/cli.js --check scene.arch --png s.png --png-scale 0.5  # 640x400 screenshot
node src/cli.js scene.arch -o out.txt --brief               # report only status, errors, warnings
node src/cli.js big-3d-scene.arch --timeout 300              # allow each step up to 300 s (default 30)
node src/cli.js big-3d-scene.arch --lean                     # leave out the formulas Arch rebuilds on opening (much smaller files)
node src/cli.js --decompile "My graph.txt" -o mygraph.arch  # save file -> script
node src/cli.js --guide                                     # print the guide
node src/cli.js --guide geometry,animation                  # print only these topics
```

Guide topics: `workflow format syntax geometry animation text operators script mistakes` (a unique prefix such as `geo` also works).

Exit code 0 means OK, 1 means the script has errors, 2 means a usage or environment problem. `--json` prints the full result.

Every browser step has a time limit, so a check always ends. If Chrome's page crashes, the check stops at once and reports it. That usually means it ran out of memory: a very large 3D scene takes about 2 GB per page and a check opens two, so run fewer big checks at the same time.

## SVG drawings (svg2arch)

```sh
node src/svg2arch.js drawing.svg                        # writes drawing.arch (scene script) and drawing.txt (save file)
node src/svg2arch.js drawing.svg -o out/pic.txt --png shot.png --png-scale 0.5
node src/svg2arch.js drawing.svg --check --png shot.png # convert and run in Arch, write no save file
node src/svg2arch.js drawing.svg --script-only          # only the scene script, no browser
node src/svg2arch.js drawing.svg --no-polygons          # inequalities instead, for Arch 2.0.05 to 2.0.08
```

Every filled shape of the picture becomes a **filled polygon**, drawn exactly by Arch 2.0.09+ and stacked in the SVG's painting order; filters (blur, shadows, ...) are ignored. The output enables *ordered drawing* (顺序绘图) and disables smart color inversion to preserve the SVG's colors and opacity. `--no-polygons` fills shapes with inequalities instead, which Arch 2.0.05 and later can show, and `--flatten` makes inequality files for builds before 12202. Converting `examples/svg/lighthouse.svg` gives 76 polygons over 742 hidden vertex points (823 entries, `examples/svg/lighthouse.arch`); with `--no-polygons`, 97 entries (42 outlines) and 493 inequality edges; with `--flatten`, 166 entries and 1087 edges. Options: `--tolerance <px>` (how far flattened curves may stray, default 0.5 px at the saved zoom; larger means fewer edges), `--gradient-steps <n>` (at most this many colour bands per gradient, default 24), `--max-edges <n>`, `--title`, `--axes`, `--no-polygons`, `--flatten`, `--no-seams`, `--timeout`, `--json`; with inequalities also `--precision <n>` (Arch's sampling, default 4 = a 5 px grid) and `--no-outlines`. Run `--help` for the full list.

Supported: paths (all commands, arcs), basic shapes, `<g>`, `<use>`/`<symbol>`, nested `<svg>`, transforms, `<style>` sheets (type, class, id, attribute selectors, descendant and child combinators, `!important`), presentation attributes and `style`, inheritance, `currentColor`, every CSS colour syntax, `fill-rule`, fill/stroke/group opacity, strokes with joins, caps, miter limits and dashes, `paint-order`, `clip-path`, linear and radial gradients (as bands of solid colour), masks (approximated as clips), and `<text>` (as Arch text boxes). Not drawn: filters (on purpose), images, patterns, markers.

How a picture becomes polygons: Arch 2.0.09 can fill a `polygon(...)` with any colour and opacity (`fill=`, `fillOpacity=`), drawn exactly by the GPU with an even-odd rule rather than sampled on a grid. Shapes are layered as described for inequalities below (painting order, hidden parts dropped, same-colour shapes merged); each layer becomes one polygon per group of parts, over hidden vertex points (`point(V1,x,y) | hidden label=none`, shared where shapes meet). A polygon is a single closed vertex list, so its holes, islands and separate parts are joined to its first vertex by bridges, each traversed there and back: an even-odd fill ignores a segment crossed twice, and the polygon's outline, which would draw the bridges, is fully transparent. Edges stay exact at any zoom, so no outlines or corner fixes are needed; lower shapes reach a pixel (not a sampling cell) under their neighbours against antialiasing seams, and gradient bands may be as thin as 2 px. Measured on the bundled Arch (headless Chrome):

| | polygons (default) | `--no-polygons` (inequalities) |
|---|---|---|
| `lighthouse.svg`: entries, save file, build with reload check | 76 polygons + 742 vertex points, 278 KB, 3.8 s | 97, 281 KB, 4.0 s |
| `lighthouse.svg`: redraw after a zoom, opening the file | 67 ms (the two frames measured), 0.26 s | 167 ms, 0.37 s |
| 40 rings with holes (~2300 edges): entries, save file, build | 41 polygons + 2300 vertex points, 0.8 MB, 5.0 s | 82, 1.5 MB, 5.9 s |
| same: redraw after a zoom, opening the file | 67 ms, 0.52 s | 650–820 ms, 1.04 s |

The cost is one Arch object per vertex: they fill Arch's object list (hidden, unlabelled), and a picture with ~7000 vertices takes Arch about 1.7 s to open (the converter warns above 10000). Older Arch builds ignore the fill colour and show nothing for these polygons. The build adds runs of plain points like these in one go, as Arch's own vector drawing does, rather than one Agent call each, whose undo snapshots would grow with the square of their number.

With `--no-polygons` (or `--flatten`), each shape becomes an inequality instead. How a picture becomes inequalities:

- **Layers in painting order.** Each shape is written whole, bottom to top, as the SVG paints it. Nothing is cut out of what lies beneath, so a shape's outline is drawn once, by the shape itself: no seams and no notches where pieces meet. A lower shape that borders a later one reaches about a sampling cell beneath it, and each gradient band reaches under the next, so Arch's interpolation leaves no gap along a shared edge either. Shapes that later opaque ones hide completely are dropped, partly hidden ones are trimmed when that saves edges, and shapes of the same colour are merged into one entry when nothing drawn in between overlaps them.
- **One signed distance per entry.** Each fill entry is `cos(pi*(W))/sqrt(D)<0`. `W` counts the edges a ray from (x, y) crosses (odd inside), one `heaviside` term per edge; `1/sqrt(D)` is about the distance to the nearest edge, from one term per edge. So the left side is a signed distance, and Arch, which samples the inequality on a pixel grid and interpolates between samples, draws each edge where it really is. Both parts of each edge's terms are written from the same exact vertex coordinates, so they vanish on exactly the same line. Products instead of powers keep Arch's compiled evaluation fast (about 0.6 ms per edge for a full redraw at the default precision). Coordinates are the SVG's user units with y flipped. A piece with more than `--max-edges` edges (say a background with hundreds of holes) is split into tiles, each reaching a cell under the next, because Arch parses very long entries slowly.
- **Outlines.** Arch samples an inequality on a grid of 20/precision pixels and joins the samples with straight lines, so it cuts convex corners off and rounds concave ones by a few pixels. A point list, by contrast, is drawn exactly. So after each opaque fill comes a point list of the same colour along its outline, one sampling cell wide and moved half its width inside the shape: its outer edge is the true outline, and it paints over whatever the sampled fill misses along it. Arch draws a point list as one rectangle per segment, with no joins, so at a convex corner both segments reach past the vertex to the miter point (corners of 90° or more come out exact; sharper tips a little short). At a sharp concave corner the fill would still bulge past the corner, so a small diamond is cut out of the fill there, within what the outline paints back. Outlines are left out where later opaque shapes hide them, and translucent fills get none (they would blend twice). At the saved zoom the edges are exact; zoomed out, shapes look up to half an outline width (2.5 px) bigger, because Arch keeps line widths in pixels. `--no-outlines` leaves them out.
- **Thin strokes.** A stroke narrower than about 1.5 grid cells would break up as a region, so it becomes a point list of that pixel width, in its place in the painting order, with its joins closed the same way and square or round caps extended.
- **White and near-white.** The default converter writes `@set smartColorInversion=false`, so white and near-white shapes keep their original RGB colors and are drawn as ordinary layers, not holes or substitute inks. The legacy `--flatten` path retains its white-canvas approximation for older engines.
- **Translucency.** Arch 2.0.05 and later (bundled: 2.1.04) use standard alpha blending (50% blue over opaque red gives approximately RGB 128,0,128). Older Arch 12202 used a lighter nonstandard blend; converter compatibility handling depends on the target engine. Reconvert legacy translucent artwork for the current engine instead of reusing old compensated colors.

`--flatten` is the method for Arch builds before 12202, which fill overlapping inequalities in grid-scan order rather than entry order and draw point lists beneath all fills: the converter computes what is visible (Clipper boolean operations), every opaque shape cutting its area out of everything beneath it, and writes regions that never overlap, one per colour, with point lists along shared boundaries to hide the seams between them. Thin strokes become equations `...=0`, which those builds draw above the fills (with automatic breakpoint detection switched on, so the jumps along each open line's "cut" are not drawn). That takes more edges, has no outlines, and leaves small notches where a seam meets a corner.

The conversion reports unsupported features and, with inequalities, parts thinner than the sampling grid (they may show gaps; use a higher `--precision` or zoom in) and the approximate redraw time: Arch redraws on every pan and zoom, so inequality drawings with thousands of edges feel slow; `--tolerance 1` or fewer gradient steps help.

## Animated SVGs (svg2arch-anim)

`svg2arch-anim` samples SMIL and CSS animations in Chrome and converts the snapshots into Arch's frame-by-frame playback, with a scene script (`.arch`) and save file (`.txt`):

```sh
node src/svg2arch-anim.js examples/svg/animated-orbit.svg --duration 2 --fps 12 -o moving.txt
node src/svg2arch-anim.js moving.svg --duration 1 --start 0.5 --check --png shot.png --png-scale 0.5
node src/svg2arch-anim.js moving.svg --duration 2 --script-only -s moving.arch
node src/svg2arch-anim.js moving.svg --duration 5 --fps 30 --max-frames 150 --timeout 120 --json
```

`--duration` is required and must be positive seconds. `--fps` is an integer from 1 to 60 (default 12); `--start` is nonnegative seconds (default 0). The converter samples **`ceil(duration*fps)` frames at `start+i/fps`**, for `i=0..ceil(duration*fps)-1`: the interval **excludes `start+duration`**, so a 2-second animation at 12 fps samples 0 through 23/12 seconds, not the final instant at 2 seconds. The frame budget defaults to 120; raise `--max-frames` explicitly up to the hard limit of 600. Requests exceeding the budget fail rather than silently dropping frames.

**Open the save file in Arch and press Play manually** to start frame playback; conversion/build screenshots show the initial frame. The output contains converted geometry for each frame, not an embedded SVG or a live browser animation. File size, sampling/conversion work, and Arch build/load cost grow with the frame count and drawing complexity. Start with a short duration, low fps and simple shapes; reduce detail with `--tolerance 1` or fewer `--gradient-steps` when necessary. `--timeout` increases the time allowed per Arch build step.

Chrome is required **even with `--script-only`**, because sampling uses the browser. SVG scripts (including event handlers) and external resources are disabled; script-driven animations and animations depending on remote stylesheets, images or fonts are not supported. SMIL and CSS animation snapshots still pass through the static SVG converter: its supported shapes and limitations above apply (for example, filters are ignored, images/patterns/markers are not drawn, gradients use bands). Text that remains unchanged across all sampled frames is exported once as a shared overlay above the geometry (with a warning), because Arch text boxes do not support frame tags; text that changes between frames is rejected. Convert text to paths first for animated text or exact painting order. Animated nested viewports, use instances and text layout may be approximate. Read the conversion warnings for approximations or skipped content.

Frames are filled with polygons by default, each frame naming its own vertices (`F1V1`, `F2V1`, ...). The CLI also accepts the static conversion controls `--tolerance`, `--precision`, `--gradient-steps`, `--max-edges`, `--title`, `--axes`, `--no-polygons`, `--flatten`, `--no-seams`, `--no-outlines`, plus `-o`/`--out`, `-s`/`--script`, `--check`, `--png`, `--png-scale`, `--html` and `--json`. `--check` writes no save or implicit script; an explicit `--script` still exports it. `--script-only` cannot be combined with `--check` or `--png`.

For MCP, use `arch_svg_animation` with exactly one of `svg_path` or `svg`, required `duration`, and `output_path` (or `check: true`). Animation options are `fps`, `start`, `max_frames`; conversion options mirror `arch_svg`, with `max_edges` and `seams` also available. `script_path`, `screenshot`, `screenshot_scale`, `timeout_seconds` and `lean` work as on the static tool. For example:

```json
{"svg_path":"/absolute/path/moving.svg","duration":2,"fps":12,"output_path":"/absolute/path/moving.txt","screenshot_scale":0.5}
```

## 3D models (mesh2arch and @mesh)

Arch 2.0.09 can keep a triangle mesh with its own colours in a save file (`webglMesh`) and draw it in 3D view, but cannot import a model file into it. `mesh2arch` (or `arch_mesh`) does:

```sh
node src/mesh2arch.js teapot.glb                        # writes teapot.arch (scene script) and teapot.txt (save file)
node src/mesh2arch.js part.stl -o out/part.txt --color teal --png shot.png --png-scale 0.5
node src/mesh2arch.js scan.ply --fit 0                   # keep the file's own coordinates and size
node src/mesh2arch.js model.obj --up z --shade off --check
```

It writes a short scene script around an `@mesh` line, so the model can be combined with anything else Arch draws:

```
@view 3d azimuth=35 elevation=25
@mesh teapot.glb fit=8 move=0,0,2
@mesh "base plate.stl" color=gray opacity=0.6
z=0 | opacity=0.3
```

- **Files.** glTF 2.0 (`.gltf` with its `.bin` or data-URI buffers, `.glb`), with node transforms (mirrored nodes keep their faces outward), base colour textures, vertex colours and material base colours; OBJ with its `.mtl` diffuse colours and `map_Kd` textures; STL, ASCII or binary; PLY, ASCII or binary, with vertex colours; JSON with `positions`, `indices` and `colors`; and an Arch save file or mesh JSON, whose mesh is kept exactly (this is what decompiling a file with a mesh uses). Not supported: Draco or meshopt compression, texture maps other than the base colour, points and lines.
- **Textures.** Arch's mesh has one colour per vertex, so a texture is sampled there: Chrome decodes the image (PNG, JPEG, WebP; downsized to 1024 px), each vertex takes the colour at its texture coordinates (bilinear, with the sampler's wrap modes), multiplied in linear light by the material's base colour and the vertex colours as glTF specifies. Detail finer than the mesh (printed text, small patterns) is lost; dense models keep more of it.
- **Placement.** Paths are relative to the script. glTF and OBJ are y-up, Arch is z-up, so they are turned upright (`up=z` if a file is already z-up; STL, PLY and JSON default to z). `fit=s` centres the model at the origin and scales its largest side to `s` (mesh2arch: 10, a good size in Arch's default -8..8 box); `scale=k` scales the file's coordinates instead; `move=x,y,z` then moves it.
- **Colours and light.** Arch's mesh shader has no lighting, so a single-colour model would show as a flat silhouette. Colours that are not the model's own vertex colours are therefore shaded once, by a fixed light from above on the default camera's side, per vertex, with the normals of the faces around it. Faces meet by position (models repeat vertices along texture and material seams), and a vertex is split only where an edge sharper than 50° would light its faces differently. `shade=off` keeps flat colours; `color=` paints the whole model.
- **The file.** Each `@mesh` line becomes one layer (with its own `opacity`, `hidden`) of the file's one mesh: positions as float32, triangle indices as deltas and RGB colours, byte-planar and gzipped, as Arch's `arch-indexed-triangles-v1` format expects. The build installs the layers in the page, waits until Arch has decoded them, and the reload check compares the saved mesh too. A mesh with hundreds of thousands of triangles adds several MB; the converter warns above 400000.

## SVG on 3D surfaces (svgsurf, experimental)

`src/svgsurf.js` wraps an SVG drawing onto a parametric surface, like a texture on a 3D model. It writes a scene script; build it with the CLI as usual.

```sh
node src/svgsurf.js examples/svg/badge.svg -o badge-sphere.arch --view "azimuth=15 elevation=15 unit=90"
node src/svgsurf.js examples/svg/lighthouse.svg --surface torus --place=-0.65,0.65,-1.35,1.35 -o lighthouse-torus.arch --view "azimuth=0 elevation=12 unit=78"
node src/svgsurf.js examples/svg/lighthouse.svg --surface wave --place=-2.7,2.7,-1.8,1.8 --base none -o lighthouse-wave.arch --view "azimuth=-90 elevation=40 unit=80"
node src/svgsurf.js drawing.svg --surface "u;v;0.3*sin(u)*cos(v)" --domain=-3,3,-2,2   # any surface in u and v
node src/cli.js badge-sphere.arch -o badge-sphere.txt --timeout 600
```

`--surface` takes a preset (`sphere`, `torus`, `cylinder`, `wave`) or `"X;Y;Z"` in `u` and `v` with `--domain u0,u1,v0,v1`. `--place u0,u1,vb,vt` is the texture mapping: the picture's left and right edges go to `u0` and `u1`, its bottom to `v = vb` and its top to `v = vt` (the sphere's default wraps it all the way round, equirectangular). `examples/svg/badge-sphere.*` and `examples/svg/lighthouse-torus.*` were made with the first two commands. `examples/world-globe/` wraps an equirectangular world map (Natural Earth 110m) onto a globe, coloured by continent, or by country with latitude and longitude lines drawn in as decals. Run `--help` for every option.

How it works:

- **Decals, not textures.** Arch's 3D shader gives each surface one flat colour, so every colour region of the picture becomes surfaces of its own. Hidden parts are cut away first (each shape loses what later opaque shapes cover), which leaves disjoint colour regions; opaque regions of one colour are merged.
- **Exact strips.** Each region is cut into x-monotone strips. A strip is the patch `surface(S(U,V)+L*N(U,V),s,0,R,w,0,1)` with `U(s)` and `V(s,w) = lo(s)+w*(hi(s)-lo(s))` piecewise linear (`a+b*s+sum c*abs(s-k)`), their knots on Arch's mesh columns, so corners and straight edges are exact in (u, v). Arch meshes a parametric surface on R x R steps, R = floor(3.125 x implicitPrecision), at most 60 (25 at the default `--precision 8`); wide or tall strips are subdivided so no flat mesh cell sags into the layer beneath it.
- **Lift.** Arch draws all 3D objects into one depth buffer, so a decal lying exactly on the surface would flicker against it. Each decal is lifted along the unit normal: about 0.1% of the surface's size per level. Neighbouring regions get different levels (a colouring of their adjacency graph, usually 3 or 4 levels), and each reaches a hair under its neighbours on higher levels, so no crack shows the surface between them. Translucent shapes go above the opaque ones and blend in Arch's ordered drawing.
- **Normals.** The presets have closed-form unit normals; give one for your own surface with `--normal "NX;NY;NZ"`. Without it, Arch computes the normal by central differences, which works for any surface but makes the file several times bigger and slower to open (the `wave` example: about 10 MB, about a minute to check, against about 10 s for the torus).
- **Orientation.** The tool samples the surface to find which side is outside and orders each patch's parameters so its normal faces out, because Arch draws surfaces facing away from the camera at half brightness.

Limits: text is skipped, and images, filters, patterns and markers are not drawn (as in svg2arch). Every patch gets the same R x R mesh, so the cost grows with the number of strips (the lighthouse needs about 290 surfaces). Lowering the precision in Arch rounds corners a little. At grazing angles the lift can show. Keep the surface's size times `unit` in `@view` under about 300, or Arch's 3D box (±8 view units) clips the front of the surface.

## Configuration

| Variable | Default |
|---|---|
| `ARCH_HTML` | `index.html` next to this README. Point it at a newer Arch build to use that, e.g. the `index.html` of an arch-core checkout (from 2.0.09 its `arch-assets/` folder, and in 2.0.09 also `gamma/`, must sit beside it). |
| `ARCH_BROWSER_PATH` | Not set: tries Playwright's Chromium, then Chrome, then Edge. |
| `ARCH_BROWSER_CHANNEL` | e.g. `chrome`, `msedge`. |

## How it works

`src/engine.js` serves `index.html` to Chrome from a made-up address (`https://arch.invalid`) that Playwright answers itself, together with the files of Arch's own `arch-assets/` folder beside it (from 2.0.09 Arch loads its scripts, styles and WASM from there; 2.0.09 also from `gamma/`, which is served too), and blocks every other request: no login, cloud, AI quota or notices. Because the page isn't `file://`, JavaScript in operators or `@script` can reach neither your disk (beyond Arch's own files) nor the network (Arch 12201+ also runs that code in its own QuickJS sandbox). Page work has a 30 s limit, so an infinite loop fails the check instead of hanging. It waits for startup, then evaluates `src/page-runner.js` in the page. The runner uses `window.ArchAgentProtocol.AgentAPI` (the same validated API Arch's built-in Agent uses) for objects, styles, sliders, view and settings. Then it calls `archInstance.exportStateObject()` exactly as *Save* does. A second preloaded page runs `archInstance.loadState()` on the result (what *Open file* does) and compares every object, plus text boxes, frame settings, operator code and the script. If there is an `@script`, that page then runs it for 2 s, as the Run button would, to catch runtime errors. The MCP server keeps the browser and two preloaded pages warm, so a check takes about 1 s after the first call.

Lines longer than 6000 characters (svg2arch regions often are) also go in through `addEntry`, because the Agent API refuses them.

Arch computes curves and geometry in a worker by default (异步绘图, asynchronous drawing). The build page switches that off while it runs the script, so the checks see every value and operator error as Arch computes them, and saves the file with it on, as Arch does. The verification page keeps it on and waits until Arch has finished before it compares and takes the screenshot. While the build page runs the steps it also pauses drawing and the sidebar's entry list, which Arch would otherwise redo for every entry after each new one (minutes for a big svg2arch picture), and draws and lists everything once at the end. `@set orderedDrawing=true|false` switches ordered drawing, which the Agent API has no setting for; it is on by default in new 2.0.09 documents, and whenever it is on the reload check also compares the drawing order.

The tool depends on `window.archInstance`, `window.ArchAgentProtocol` and the save format in `index.html`. The bundled Arch is **2.1.04**, `appVersion=20104` (replacing 2.0.09), from upstream **arch-core revision `7c91ca0` (2026-12-09)**: `index.html` (SHA256 `c4f150f64eb495efb17dc20ad67d7d888f21841776e24ca47fcb164751f7573f`) and the `arch-assets/` folder it loads (2.0.11 moved everything there and dropped `gamma/`), copied unchanged. The skill and guide were checked against that revision's embedded `skillLibrary` (unchanged since 2.0.09), parser and APIs. 2.1 adds 3D geometry (`point3D`, `plane3D`, `sphere3D`, `prism3D`, ... 40 commands, see `--guide geometry`), which scripts can use and the decompiler writes back, and a new interface whose canvas starts beside the sidebar instead of under it (`offsetX` in new files is 435 rather than 845; Arch converts older files when it opens them). 2.0.09 switched ordered drawing and breakpoint detection on for new documents (both were off), so svg2arch, svgsurf and the decompiler state both settings explicitly. To update Arch, replace `index.html` and `arch-assets/` with those of the new arch-core revision (the file names inside change with every release), then run `npm test`: it builds every example, checks computed values, and round-trips save files.

Arch's input box keeps any line it cannot read as a `//` text note, without a message. The runner temporarily wraps `addEntry` while it creates each line, so such a line fails with Arch's reason instead. Arch's Agent API refuses `{` `}`, so lines with a parameter range in braces go in through `addEntry`, as Arch's own input box does.

## Limitations

- Scripts can't express hand-drawn annotations, images, PDFs, audio or statistics tables. `arch_decompile` lists anything it drops.
- 3D models: textures are sampled once per vertex, so detail finer than the mesh is lost, and the light baked into the colours stays put when the view turns. A mesh is a picture: Arch 2.0.09+ shows it in 3D view only, and scripts cannot refer to it or measure it. Older Arch builds ignore it.
- svg2arch: polygon fills need Arch 2.0.09 or later (older builds show nothing for them) and add one hidden object per vertex to Arch's list. With `--no-polygons`, Arch samples inequalities on a pixel grid, so corners are slightly rounded and details thinner than the grid can break up; very detailed drawings redraw slowly. Text uses Arch's font at an approximate position and is not clipped. Gradients are drawn as bands. With smart color inversion enabled, the colours of a converted picture can change between themes; disable it with `@set smartColorInversion=false` in 2D when needed.
- JavaScript operators run in the user's Arch as soon as a file is opened (in Arch's sandbox since build 12201); that's how Arch works, not something this tool adds. In that sandbox they are much slower than plain math, so keep them out of 3D surface equations. `@script` only runs when the user presses Run. Treat AI-written JavaScript like any code you ship: read it before sharing the file.
- Legacy SVG saves compensated for Arch 12202's nonstandard transparency; Arch 2.0.05 and later blend normally, so reconvert old translucent pictures (see above).
- Geometry commands are 2D. 3D supports surfaces, implicit 3D, parametric surfaces and space curves, plus camera angles, zoom and the box centre.
- The saved view is pixels-per-unit around a center, so other screen sizes show a slightly different region.
- Checks catch syntax errors, unknown names, renames and invalid objects. They can't tell whether a valid figure is the one you *meant*, which is what the screenshot and value list are for.

## License

The arch-mcp code and documentation in this repository (`src/`, `test/`, `docs/`, `examples/`, `skill/`, this README) are released under the [MIT License](LICENSE). svg2arch uses [clipper-lib](https://www.npmjs.com/package/clipper-lib) (Angus Johnson's Clipper, Boost Software License), installed by `npm install`.

`index.html` (the Arch graphing calculator) and `Arch图形计算器语法与对象创建说明.txt` (its syntax manual) are © Arch's authors. They are included so the tool works out of the box and are **not** covered by the MIT License.
