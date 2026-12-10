# Arch scene scripts: guide for AI agents

Arch is a GeoGebra-like graphing calculator. You describe a figure as a **scene script**. The tool runs it in the real Arch engine and writes an Arch save file (`.txt`, JSON) that users open with Arch's *Open file* button.

Reference baseline: bundled Arch 2.1.04 (`appVersion=20104`), arch-core revision `7c91ca0` (2026-12-09). Checked against its embedded `skillLibrary`, parser and APIs; browser-Agent tool names are not scene-script directives.

**Never write save-file JSON by hand.** It contains parser-computed fields. Always go through the tool.

## Workflow

1. Write a script (one Arch expression per line).
2. Check it (`arch_check` / `arch-build --check`). Read every error and warning, verify the computed values in the object list, and look at the screenshot.
3. Fix and re-check until clean, then build (`arch_build` / `arch-build scene.arch -o out.txt`).
4. To change an existing save file: decompile it (`arch_decompile` / `arch-build --decompile`), edit the script, rebuild.
5. To turn an SVG picture into an Arch file, use `arch_svg` / `svg2arch drawing.svg` rather than writing a script: it fills every shape with an exact polygon (Arch 2.0.09+; `--no-polygons` / `polygons: false` gives inequalities for older Arch), stacked in the SVG's painting order, and writes both the script and the save file.
6. To bring a 3D model (glTF/GLB, OBJ, STL, PLY) into Arch, use `arch_mesh` / `mesh2arch model.glb`, or an `@mesh` line in a script (see WebGL meshes).

The build stops with errors (and writes nothing) for syntax errors, unknown object names, renamed duplicates, and invalid options. Arch's own input box keeps a line it cannot read as a `//` text note without any message; the tool reports that line as an error instead, with Arch's reason. Warnings mean the file is valid but something may be unintended. Take them seriously, especially "no valid position" and "auto-created variable".

## Script format

```
@title Circular motion                       # file name shown in Arch
# comment lines start with #
a=0.1                | min=0 max=1 step=0.0025 mode=forward play
circle(c,O,2)        | color=blue thickness=4
point(P,c,a)         | color=red
segment(op,O,P)      | dash=long
y=x^2                | ref=parab color=#8e24aa
intersect(I,parab,c,1,1)
//A free-text note (verbatim, no options)
@style last | color=gray
@view x=-4..4 y=-3..3
@set gridStyle=dots showAxisNumbers=false
```

- **Object line**: `<Arch expression>` optionally followed by `|` and options. Order matters: create things before referring to them.
- **Text line**: starts with `//`; the rest is shown as a note. Options are not parsed on text lines; use `@style last | ...`.
- `#` starts a comment, on its own line or after an object line or directive (not inside `//` text lines).

### Object options (after `|`, space separated)

| Option | Meaning |
|---|---|
| `ref=name` | Label for this object, usable in later lines. Essential for math curves: `y=x^2 \| ref=parab` then `intersect(I,parab,...)`. The tool substitutes the real auto-number (`func1`, `eq2`, ...), which you cannot predict. Do not reuse an object name as a ref. |
| `color=` | `red orange yellow green teal cyan blue indigo purple pink brown black gray white`, `#rrggbb`, or `hsb(h,s,b)`; HSB components accept numbers or expressions, e.g. `hsb(100*a,80,90)`. Nominal scale 0..100. |
| `opacity=` | Number 0..1 or quoted expression, e.g. `opacity="0.3+0.5*a"` (1 = opaque). Useful for inequality regions and 3D surfaces. |
| `thickness=` | Number 0..20 or quoted expression, e.g. `thickness="2+3*a"` (default 3; zero allowed). |
| `hidden` | Create invisible (still usable as a dependency). |
| `dash=solid\|long\|short\|dotted` | Geometry objects only. |
| `label=none\|name\|"Custom text"` | Geometry objects only: hide the label, show the name, or show custom text. |
| `fixed` | Points only: user cannot drag it. |
| `fill=` | `polygon` and `polyeq` only (Arch 2.0.09+): fill colour, as for `color=` but numbers only (a fill cannot be animated), or `fill=none`. Without it Arch fills a polygon with its line colour at half its opacity (none when the line is fully transparent). |
| `fillOpacity=` | `polygon` and `polyeq` only: fill opacity 0..1 (1 = opaque). Alone it fills with the line colour at that opacity. `color=... opacity=0 fill=...` gives a filled polygon without an outline. |
| `min= max= step=` | Slider range for an **independent variable** (`a=1`) or a **point on an object** (`point(P,c,0)`). Accepts constants like `2*pi`. |
| `mode=` | Slider animation: `pingpong` (default), `forward`, `reverse`, `once`, `once-reverse`. |
| `play` | Start animating when the file is opened. |
| `frame=N` | Frame-by-frame mode: show this object only on frame N (0 = every frame). Needs an `@frames` line. |

Dynamic styles are saved as expressions and re-evaluated when their variables, point coordinates or functions change; they are not per-sample gradients. Define dependencies first. Numeric style assignments replace the corresponding expression. For example:

```arch
phase=0.5 | min=0 max=1 step=0.0025 mode=forward play
y=sin(x) | ref=wave thickness="2+3*phase" opacity="0.3+0.5*phase" color=hsb(100*phase,80,90)
@set smartColorInversion=false
@view x=-4..4 y=-2..2
```

HSB uses Arch's normalisation (absolute values, wrapping above 100); evaluated thickness uses absolute value capped at 20, and transparency is clamped to 0..100. Keep opacity expressions in 0..1. Smart color inversion is on by default and can change perceived colors between themes; `@set smartColorInversion=false` disables it in 2D. It is unavailable in 3D.

Animation speed: Arch advances about `100*step` per second. For a span L in T seconds, use `step=L/(100*T)`. Example: `min=0 max=1 step=0.0025 mode=forward` is one lap of a circle every 4 s.

### Directives

- `@title Name`: file name shown in Arch.
- `@view x=a..b y=c..d`: fit this region (2D). Or `@view center=x,y unit=N` (N = pixels per unit). For 3D: `@view 3d azimuth=35 elevation=25` (degrees), plus `unit=N` to zoom and `center=x,y,z` to move the 3D box so it is centred on that point (z is Arch's z shift; use it instead of moving every object). Arch clips 3D scenes to that box, ±8 screen units of about 31 px each (±248 px) round the centre whatever the zoom, so a zoomed-in view cuts large objects off: `bounds=N` sets the box's half-size (`bounds=20` covers the whole canvas); it is saved in the file. `@view 2d` switches back.
- `@set name=value ...`: saved document settings only: `showAxes`, `showAxisNumbers`, `showPointLabels` (true/false), `smartColorInversion` (true/false, 2D only; default true, adapts colors for theme contrast), `gridStyle` (`grid|dots|polar|hidden`), `tmin`, `tmax` (parametric t range, default -2*pi..2*pi), `geometryMeasurementDisplay`, `showHiddenMath`, `showHiddenGeo`, `implicitPrecision` (0.5..20, default 4: how finely implicit 3D and parametric surfaces are meshed; a parametric surface gets floor(3.125×value) grid steps per side, at least 4 and at most 60, so 12 gives 37 instead of the default 12; higher values look smoother but take longer to draw. In 2D it sets the sampling grid for equations and inequalities: 20/value pixels), `autoBreakpointDetection` (true/false, default true since Arch 2.0.09, false before: Arch drops sign changes that are jumps rather than zeros when drawing equations; svg2arch line drawings rely on it), `orderedDrawing` (true/false, Arch 12202+, default true since 2.0.09, false before: draw every object in the order of the script, later lines on top, inequality fills included; with `orderedDrawing=false` Arch fills overlapping inequalities in grid-scan order and draws equation lines above all fills), `coordinateLocked` (true/false, default false: locks the view against panning and zooming; saved since Arch 2.0.09). Decompiled files always state `autoBreakpointDetection` and `orderedDrawing`, so they rebuild the same on any Arch version.
- `@style target | options`: restyle an existing object by name, ref, auto-number, or `last`.
- `@text x=.. y=.. [size=] [color=] [width=] [height=] [smart|plain] | content`: canvas text box (see below).
- `@frames total=N fps=F [current=K] [bind=expr]`: turn on frame-by-frame playback (see below).
- `@mesh model.glb [fit=] [scale=] [move=] [up=] [color=] [shade=] [opacity=] [hidden]`: import a 3D model as a WebGL mesh (see below).
- `@operator name(params)` … `@end`: JavaScript operator (see below).
- `@script` … `@end`: the global ArchScript program (see below). Only one per file.

Always add an `@view` that frames the interesting part; Arch's default is centered at the origin at about 100 px per unit. The saved scale is in pixels per unit, so the visible region is somewhat larger or smaller on other screens.

## Arch expression syntax

### General rules
- One object per line. ASCII only: `( ) , . + - * / ^`. Function calls need parentheses: `sin(x)`.
- **Names are case-insensitive**: `A` and `a` clash, and `F` clashes with a function `f`. Use distinct names (`P1`, `Q2`, `rot`, ...).
- Do not name things `x y z e pi`, built-in function names, geometry keywords, `O`, `Xaxis`, `Yaxis`, or auto-number patterns like `func1`. `t` may name a variable or function; a parametric curve without its own range still uses `t` as its parameter.
- Constants: `pi` (or `π`) and `e`. Write `0.001` or `10^(-3)` rather than `1e-3`.
- Implicit multiplication works (`2x`, `2(x+1)`, `2sin(x)`), but write `*` between multi-letter names (`a*b`).
- Numeric right-hand sides support `%`, comparisons (`== != === !==` included), `&&`/`||`/`!`, and `?:`: `y=(x<0?-x:x^2)`. Logical conditions use zero=false, nonzero=true, unlike smart text. Top-level comparisons can be classified as equations/assignments; keep conditions inside the RHS.
- Not supported: postfix factorial (use `gamma(n+1)`), `|x|` (use `abs(x)`), chained inequalities `-1<x<1`, degree symbols. Prefer `^` over `**` for consistent Arch real-power semantics.
- `[A,x]` and `[A,y]` read the coordinates of an existing point A. Lowercase x/y, square brackets.

### Functions
- `ln exp sqrt cbrt abs floor ceil round min(a,b) max(a,b)`. `min`/`max` take two arguments. `logbase(b,x)` and `logb(b,x)` take the base first (`logbase(2,8)` is 3; they work since Arch 2.1). `log`/`lg` (base 10) are still refused by Arch's sandbox: use `logbase(10,x)` or `ln(x)/ln(10)`.
- `sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh` (radians only; sin of 30° is `sin(30*pi/180)`).
- `sum(expr,k,1,5)`, `prod(expr,k,1,5)`, `int(expr,u,a,b)` (numeric), `diff(expr,x)`, `diffat(expr,x,value)` (numeric, central difference).
- `pow gamma erf erfc elliptice elliptick sign sgn heaviside fresnels fresnelc psi lambertw li zeta sinintegral cosintegral expintegral`.
- **Domain limits are added, not multiplied**: `y=x^2+range(x,-2,2)`, `y=sin(x)+llim(x,0)` (x≥0), `y=sqrt(x)+ulim(x,4)` (x≤4). These return 0 inside and NaN outside, so `*range(...)` collapses the curve to 0.

### Math objects

| Write | Creates |
|---|---|
| `a=2` | **Independent variable** with slider. Only a plain number literal makes a slider: `a=1+1` does not. |
| `b=2*a+1` | Dependent variable (no slider). |
| `f(u)=u^2+1` | Callable function (not drawn). Draw it with `y=f(x)`. |
| `f(x)=x^2+1` | Callable function **and a separate auto-created `y=f(x)` graph**. Do not add it again. `f(y)=...` analogously adds `x=f(y)`; coordinate pairs can auto-create surfaces in 3D. Style/reference the graph rather than the definition; use non-coordinate parameters and an explicit graph when you need precise control. |
| `y=x^2+1`, `x=y^2-1` | Explicit curve (auto-number `funcN`). |
| `x^2+y^2=4`, `x*y=1` | Implicit curve (`eqN`). |
| `x^2+y^2<=4`, `y>x^2` | Inequality region (`eqN`). One relation per line. |
| `x=cos(t),y=sin(t)` | Parametric curve in t (`paraN`), x first then y. The t range is global (`@set tmin= tmax=`). For a curve with its own parameter and range, and for parametric surfaces, see below. |
| `r=root(x^2-2,x,1)` | Numeric root of expr=0 from start value 1 (expression, not equation). Arch 12202 removed the old `root[...]` form. |
| `/-/(0,0)(1,1)(2,0)/(3,1)(4,0)` | Point list / polyline (`plistN`); a top-level `/` starts a new piece. |
| `2+3` | Computed value entry. |
| 3D (after `@view 3d`): `z=x^2+y^2`, `x^2+y^2+z^2=9`, `x=cos(t),y=sin(t),z=t`, `(sin(u)*cos(v),sin(u)*sin(v),cos(u),u,0,pi,v,0,2*pi)` | Surfaces, space curves and parametric surfaces. Geometry commands are 2D only. |

Single-letter names used before being defined are **auto-created** as variables (value 1, range -2..2), and the report warns. Define variables first.

### Parametric curves and surfaces

A parametric object can declare its own parameters, each with a range. Three spellings mean the same thing:

| Form | Curve (2D or 3D) | Surface (3D) |
|---|---|---|
| tuple | `(cos(q),sin(q),q,0,2*pi)`, `(cos(q),sin(q),q/4,q,0,8*pi)` | `(X,Y,Z,u,umin,umax,v,vmin,vmax)` |
| braces | `x=cos(q),y=sin(q){q,0,2*pi}` | `x=X,y=Y,z=Z{u,umin,umax,v,vmin,vmax}` |
| prefix | `curve(cos(q),sin(q),q,0,2*pi)` | `surface(X,Y,Z,u,umin,umax,v,vmin,vmax)` |

- The coordinates come first (x, y and, for 3D, z), then `name,min,max` for each parameter: one for a curve, two for a surface. A tuple therefore has 2, 3, 5, 6 or 9 items; with 2 or 3 items it is a curve in the global `t`.
- Parameter names are local to their line: any plain name except `x y z e pi`, built-in functions and `sum prod int diff diffat`. They hide variables or refs with the same name on that line only. The two parameters of a surface need different names.
- Ranges may use variables and sliders (`u,0,2*pi*a`), but not the line's own parameters. Each range needs min < max; otherwise the object is not drawn and the report warns.
- Parametric surfaces are meshed at Arch's *equation, inequality and parametric surface precision* (the same setting as implicit 3D surfaces; `@set implicitPrecision=12` saves a finer mesh in the file). Write them in plain math, not with `@operator` functions (see below).
- Arch lights a surface at half strength where its normal points away from the camera, so give closed surfaces outward normals. Swapping the two parameter ranges (`(X,Y,Z,v,v0,v1,u,u0,u1)`) flips a surface that looks dim.
- Examples: torus `((2+0.6*cos(v))*cos(u),(2+0.6*cos(v))*sin(u),0.6*sin(v),u,0,2*pi,v,0,2*pi)`; Moebius strip `x=(1+s*cos(w/2))*cos(w),y=(1+s*cos(w/2))*sin(w),z=s*sin(w/2){w,0,2*pi,s,-0.4,0.4}`.

### Geometry commands (2D). The new object's name is always the first argument.

| Command | Notes |
|---|---|
| `point(P,x,y)` | Free point; x, y may be expressions (`point(P,cos(a),sin(a))`, `point(Q,[A,x]+1,[A,y])`). |
| `point(P,obj,u)` / `point(P,obj,u,r0)` | Point on an object; meaning of `u` depends on obj (table below). |
| `midpoint(M,A,B)` | |
| `intersect(P,o1,o2)` (+ `,1` / `,-1` or `,x0` / `,x0,y0`) | Line/circle/conic pairs: 4th arg `1`/`-1` picks the algebraic branch. Curves (`funcN`/`eqN`/`paraN`): 4th/5th args are a **starting guess** (x0,y0). For curves, always give a guess near the wanted intersection. |
| `segment(s,A,B)` `ray(r,A,B)` `line(l,A,B)` `vector(v,A,B)` | A ≠ B. |
| `parallelline(l2,l1,P)` `perpendicularline(l2,l1,P)` | Order: new name, reference line, through point. `Xaxis`/`Yaxis` work as l1. |
| `anglebisector(b,A,V,C)` | V is the vertex; result is a full line. |
| `circle(c,C,r)` / `circle(c,C,P)` | Center + radius expression, or center + point on circle (P must already exist). |
| `circulararc(arc,C,A,B)` | Center C, radius CA, counter-clockwise from direction CA to direction CB. |
| `ellipse(e1,F1,F2,P)` / `ellipse(e2,a,b)` | Foci + point on it, or axis-aligned at origin with semi-axes a, b. |
| `hyperbola(h,F1,F2,P)` | Foci + point. For a standard hyperbola write `x^2/a^2-y^2/b^2=1`. |
| `parabola(p,F,l)` | Focus + directrix line. For coefficients write `y=a*x^2+b*x+c`. |
| `polygon(poly,n,P1,...,Pn)` | n literal integer ≥ 3, exactly n points, in order. |
| `polyeq(sq,A,B,n)` | Regular n-gon on edge AB (counter-clockwise from A to B). **Arch auto-creates the remaining vertex points with the next free capital letters**, so check the report and avoid those names. |
| `length(d,A,B)` `angle(ang,A,V,C)` `area(s,n,P1,...,Pn)` | Measurements. angle is in degrees (0..180) with V the vertex. Do not rely on their names inside other expressions; compute with `sqrt(([A,x]-[B,x])^2+([A,y]-[B,y])^2)` instead. |
| `isparallel(check,l1,l2)` `isperpendicular(check,l1,l2)` `isconcyclic(check,A,B,C,D)` | Checks. Use a fresh explicit name; anonymous forms can be renamed incorrectly by duplicate handling. |
| `rotate(Q,C,P,deg)` | Rotate point P about C by **degrees** (counter-clockwise). |
| `reflect(Q,m,P)` | Reflect point P in line m, or through point m (central symmetry). |
| `translate(Q,v,P)` / `translate(Q,P,dx,dy)` | By vector v (note argument order!) or by dx, dy. Only points are transformed; rebuild shapes from transformed vertices. |
| `fitline(l,n,P1,...,Pn)` | Least-squares line. |
| `tangent(l,conic,P[,1\|-1])` | Tangent from P to a geometry circle/ellipse/hyperbola/parabola; the 4th arg picks the branch. |
| `tangent(l,curve,P[,slope0])` / `tangent(l,curve,P,x0,y0)` | Tangent from P to a math curve; slope0 is a direction hint, and x0,y0 is a hint for the touching point. |

Built-ins: `O` (origin, unless you create your own O), `Xaxis`, `Yaxis`. Example: `point(A,Xaxis,2)` is (2,0).

### 3D geometry commands (Arch 2.1+). The new object's name is always the first argument.

Every command ends in `3D` (`3Dpoint(...)` is the same as `point3D(...)`). Creating any 3D geometry object switches Arch to 3D view, so start the script with `@view 3d`; a 2D `@view x=.. y=..` after one fails. A point may be given as a literal `(x,y,z)` wherever a point is expected; numbers may be expressions of variables (`point3D(P,cos(a),sin(a),1)`) and of `[A,x]`, `[A,y]`, `[A,z]`. Angles are in degrees. Built-ins: `O3D`, `Xaxis3D`, `Yaxis3D`, `Zaxis3D`, `XYplane3D`, `YZplane3D`, `XZplane3D`. As in 2D, names are case-insensitive and `X`, `Y`, `Z` are the coordinates, so a point cannot be called `X`.

| Command | Notes |
|---|---|
| `point3D(P,x,y,z)` | Free point. `point3D(P,poly,i)`: vertex i of a polygon, solid or point list; `point3D(P,solid,face,k)`: vertex k of a face. |
| `objpoint3D(P,host,...)` | Point on an object: line/segment/curve `u`; sphere or ellipsoid `lon,lat` (degrees; a 3rd number, the radial fraction, puts it inside a solid ball); cylinder or cone `angle,heightFraction[,radialFraction]` (height 0..1); plane `u,v` (local coordinates); surface `u,v` (its parameters); implicit curve or surface `x0,y0[,z0]` (a starting guess). |
| `midpoint3D(M,A,B)` | |
| `intersect3D(P,o1,o2)` (+ `,branch` or `,x0,y0,z0`) | Lines, planes, conics, polygons, solids, curves and surfaces. Give curves and surfaces a starting guess. |
| `segment3D(s,A,B)` `ray3D(r,A,B)` `line3D(l,A,B)` `vector3D(v,A,B)` | |
| `perpendicularline3D(l,lineOrPlane,P)` / `perpendicularline3D(l,line,P,plane)` | Perpendicular to a line or plane through P; the second form stays in the plane. |
| `parallelline3D(l,line,P)` / `parallelline3D(l,plane,P,Q)` | Parallel to a line through P, or in a direction within the plane, towards Q. |
| `anglebisector3D(b,A,V,C)` | V is the vertex. |
| `tangent3D(l,conic,P[,branch])` / `tangent3D(l,curve,P[,x0,y0,z0])` | |
| `plane3D(F,A,B,C)` | Also `plane3D(F,P,v)` (point + normal vector), `plane3D(F,P,l)` (point + line), `plane3D(F,l1,l2)`, `plane3D(F,polygonOrCircle)`, `plane3D(F,a,b,c,d)` (**ax+by+cz+d=0**), `plane3D(F,solid,face)`. |
| `parallelplane3D(F,planeOrPolygon,P)` / `parallelplane3D(F,solid,face,P)` | Through a polygon or a solid's face, Arch adds a hidden helper plane (next free name such as `p1`, reported as a warning) and refers to it. |
| `perpendicularplane3D(F,line,P)` / `perpendicularplane3D(F,plane,A,B)` | Normal to a line through P, or perpendicular to a plane through A and B. |
| `tangentplane3D(F,surface,P[,x0,y0,z0])` | Sphere, ellipsoid, or a math surface. |
| `circle3D(c,C,nx,ny,nz,r)` | Centre, normal, radius. Also `circle3D(c,axis,P)` (around a line, through P), `circle3D(c,C,lineOrPlane,r)` (normal along a line or a plane's normal), `circle3D(c,A,B,C)` (through three points). |
| `circulararc3D(a,C,A,B[,normal])` `circularsector3D(...)` | Centre C, from A towards direction CB; the optional line or plane sets which side is positive. |
| `circumcirculararc3D(a,A,B,C)` `circumcircularsector3D(...)` | From A through B to C. |
| `ellipse3D(e,F1,F2,P)` `hyperbola3D(h,F1,F2,P)` `parabola3D(p,F,l)` | |
| `intersectcurve3D(c,s1,s2[,x0,y0,z0])` | Where two planes, polygons, solids or surfaces meet. |
| `polygon3D(g,n,P1,...,Pn)` | n literal, then exactly n points. |
| `pyramid3D(s,base,apex)` / `pyramid3D(s,base,h)` `prism3D(s,base,P)` / `prism3D(s,base,h)` | base is a `polygon3D`; P is where the first base vertex goes; h is a **directed** height along the base's normal (its sign follows the vertex order). |
| `tetrahedron3D(s,A,B[,C])` `cube3D(s,A,B[,C])` | Regular, on edge AB; C picks the side the base lies on. |
| `sphere3D(s,C,r)` / `sphere3D(s,C,P)` / `sphere3D(s,circle)` | |
| `ellipsoid3D(s,C,a,b,c)` / `ellipsoid3D(s,ellipse[,c])` | Semi-axes along x, y, z. |
| `cylinder3D(s,C1,C2,r)` `cone3D(s,C,apex,r)` | Also `(s,circle,h)` and `(s,circle,P)`. |
| `extrudeprism3D(s,polygonOrCircle,h)` `extrudepyramid3D(s,polygonOrCircle,h)` | |
| `reflect3D(Q,mirror,P)` | Mirror: plane, line or point. |
| `rotate3D(Q,axis,P,deg)` | About a line. |
| `translate3D(Q,v,P)` / `translate3D(Q,P,dx,dy,dz)` | |
| `dilate3D(Q,C,P,k)` | Scale P from C by k. |
| `length3D(d,A,B)` / `length3D(d,obj)` `angle3D(a,A,V,C)` / `angle3D(a,o1,o2)` `area3D(s,obj)` / `area3D(s,n,P1,...,Pn)` `volume3D(v,solid)` | Measurements, shown in the object list; angles in degrees between lines or planes too. As in 2D, do not use their names in other expressions. |

**Solids create their vertex points.** `tetrahedron3D`, `cube3D`, `prism3D` and `pyramid3D` add the vertices they make (`point3D(D,cube,1,3)`, ...) with the next free capital letters, as `polyeq` does; the report lists them as warnings. Check it and avoid those names, or style them with `@style D | ...`. Decompiled scripts restyle them the same way rather than creating them twice.

### What u means in `point(P,host,u)`

| Host | u |
|---|---|
| segment / vector | 0..1 from start to end (0.5 is the midpoint). |
| ray | u ≥ 0; line: any real (base point + u·direction). |
| geometry circle, ellipse, arc | **Fraction of a full turn**: 0 is the rightmost point, 0.25 the top. Not degrees, not radians. Arc: 0 is start, 1 is end. |
| hyperbola | u in cosh/sinh form on one branch; the other branch is u near -100000. |
| geometry parabola | Local coordinate u (not 0..1). |
| `funcN` (y=f(x)) | x-coordinate: `point(P,parab,2)` is (2, f(2)). |
| `paraN` | Parameter t. |
| `eqN` (implicit or inequality), polygon | **Angle in radians of a ray from the origin**; the point is where that ray meets the boundary. The optional 4th arg prefers the hit nearest that radius. |
| `polyeq` | Integer u (no 4th arg) is **vertex number** 1..n. For a boundary point use the 4th arg: `point(P,hex,0.5,1)`. |
| `plistN` | Point index 1, 2, 3, ... |

### Units cheat sheet
- Degrees: `rotate`, `angle`, `@view` azimuth/elevation.
- Radians: `sin`/`cos`/..., and the ray angle for `eqN`/polygon hosts.
- Fraction of a turn (0..1): points on a geometry circle, ellipse or arc.

### Making things move
- Drive several objects together: `a=0 | min=0 max=1 step=0.0025 mode=forward play`, then use `a` in them (`point(P,c,a)`, `point(Q,cos(2*pi*a),sin(2*pi*a))`).
- Animate one point on its own: put the slider options on the point on an object, e.g. `point(P,c,0) | min=0 max=1 step=0.005 mode=forward play`. Playing a point replaces an expression parameter like `a` with a number, so do not combine both approaches on one point.

## Canvas text: `@text`

```
@text x=-4.5 y=3.6 size=0.45 color=indigo | Construction steps
@text at=0.5,-1.2 size=0.35 | P = ({value(a)}, {value(f(a))})\nslope {if(f(a)-1),then(≥ 1),else(< 1)}
```

- A text box placed on the graph. `x,y` is its **top-left corner** in graph coordinates. `size` is the font height in graph units (default 0.5), so text zooms with the graph.
- The box clips its text. The tool sizes it to fit, with room for live values, unless you give `width=`/`height=` (graph units).
- `\n` (backslash n, typed literally) starts a new line.
- **Smart text** (switched on automatically when the content has `{value(` or `{if(`; force with `smart`, switch off with `plain`):
  - `{value(expr)}`: live value of any Arch expression (variables, functions, operators), 6 significant digits.
  - `{if(cond),then(text),else(text)}`: cond counts as true when its value is ≥ 0, e.g. `{if(a-2),then(a ≥ 2),else(a < 2)}`.
  - `/b` bold, `/i` italic, `/r` regular, from that point on.
- The report shows each box as it currently reads, so you can check the values.
- `//text` lines are different: they are notes in the object list, not on the graph.

## Frame-by-frame animation: `@frames` and `frame=`

```
@frames total=3 fps=1
point(L,-3,-2)   | frame=1
point(R,-1,-2)   | frame=1
segment(s,L,R)   | frame=2
circle(c,L,R)    | frame=3
```

- Works like slides. Arch's play button steps the current frame from its value to `total` at `fps` frames per second, then stops.
- An object with `frame=N` is drawn only on frame N; `frame=0` (the default) means every frame. **Frame 0 shows everything**, so the file opens showing the whole construction unless you set `current=`.
- To show cumulative steps (step 2 keeps step 1), give later frames their own copies or use a slider instead; Arch shows exactly one frame number at a time.
- `bind=expr` ties the current frame to an expression, e.g. `a=0 | min=0 max=3 step=0.01` then `@frames total=3 bind=floor(a)`. Define the variables first.
- `//` text lines and `@text` boxes are shown on every frame.

## WebGL meshes: `@mesh`

Arch 2.0.09 can draw a triangle mesh with its own colours, saved inside the file (a WebGL mesh). `@mesh` imports a 3D model into it; Arch shows it in **3D view only** (add `@view 3d`), together with the script's other objects. It is a picture, not math: it has no name, no value, cannot be referenced by other lines, and is not in Arch's object list.

```
@view 3d azimuth=35 elevation=25
@mesh models/teapot.glb fit=8 move=0,0,2
@mesh "parts/base plate.stl" color=gray opacity=0.6
z=0 | opacity=0.3
```

- Files: glTF 2.0 (`.gltf` with its buffers, `.glb`), OBJ (with its `.mtl` colours and `map_Kd` textures), STL (ASCII or binary), PLY (ASCII or binary, with vertex colours), JSON (`{"positions": [...], "indices": [...], "colors": [...]}`: x,y,z per vertex, 3 indices per triangle, RGB 0..1 or 0..255 per vertex), and an Arch save file or mesh JSON (its mesh is kept exactly). Paths are relative to the script; quote paths with spaces. Colour textures (PNG, JPEG, WebP) are sampled at each vertex, so detail finer than the mesh is lost. Not supported: Draco/meshopt-compressed glTF, other texture maps, points and lines.
- `fit=s` centres the model at the origin and scales its largest side to `s` (Arch's default 3D box spans -8..8, so 8 to 12 fills it nicely); `scale=k` scales the file's coordinates instead (no centring); `move=x,y,z` then moves it.
- `up=y|z`: the axis that points up in the file. Default `y` for glTF and OBJ, `z` for STL, PLY and JSON; Arch's z points up.
- Colours: its texture, else the model's vertex colours, else its material colours, else light gray; `color=` paints it all one colour (name, `#rrggbb`, or `hsb()` with numbers). Arch's mesh shader has no lighting, so lighting is baked into the colours (`shade=on`, the default except for the model's own vertex colours, which usually have it already); `shade=off` keeps flat colours.
- `opacity=` (0..1) and `hidden` apply to the whole model. Each `@mesh` line is one layer; all layers go into the file's one mesh.
- The report lists each mesh's vertices and triangles. A mesh with hundreds of thousands of triangles makes the file several MB.
- Decompiling a file with a mesh gives `@mesh <the original save file>`, which imports its mesh unchanged.

## JavaScript operators: `@operator`

```
@operator clamp(v, lo, hi)
  return Math.min(hi, Math.max(lo, v));
@end
sq(u)={ return u*u; }          # one-line form, as typed in Arch
y=clamp(2*sin(x),-1,1)
```

- The body is a JavaScript function body that **returns a number**. Parameters are plain numbers. Use `Math.*`.
- After definition the operator works in every expression, slider, geometry argument and `{value(...)}`.
- Arch calls it thousands of times while drawing, so keep it fast and pure: no timers, no DOM, no `arch` calls.
- Arch runs operators in its script sandbox (QuickJS, isolated from the page and the network). Each call is much slower than plain math: an operator inside a 3D surface made meshing about 50 times slower (440 ms instead of 8 ms). Use operators for values computed once per change (`turn=dance(1,a)`), not inside surfaces or dense curves.
- If it throws, Arch silently turns that value into NaN. The tool reports how often it threw. An infinite loop makes the build time out.
- Names follow the usual rules: unique, case-insensitive, not a built-in.
- **Operators run in the user's Arch when they open the file**, so only write ordinary math code.

## Global program: `@script`

```
@script
let t = 0;
setInterval(() => {
  t += 0.03;
  arch.valuesetting('a', 1.5 + 1.5 * Math.sin(t));
}, 30);
@end
```

- Stored in the file. **Arch never runs it on open; the user presses Run** in the code panel. Use it for things a slider cannot do: scripted motion, several values moving together, timed sequences, reactions to clicks.
- Create the objects with normal script lines. Use the program to change them: running `arch.create` adds new objects every time the user presses Run.
- The tool syntax-checks it, and also **runs it for 2 seconds in an isolated copy** (no network, no file access) and reports runtime errors, plus a second screenshot. The saved file is never modified by that test run.
- It is JavaScript in strict mode with `arch`, `setInterval`, `clearInterval`, `setTimeout`, `clearTimeout`, `addEventListener` provided. Stopping the script clears its timers, listeners and pen drawings.
- Arch runs it in its script sandbox (QuickJS): network access and opening web pages are blocked, and error messages read like `'name' is not defined` rather than Chrome's wording.

### The `arch` API (most useful parts)

Calls marked *(async)* take effect on the next tick, so do not read their result on the same line.

| Call | Does |
|---|---|
| `arch.valuesetting(name, value, max, min, step, playState, playMode)` | Set an independent variable; trailing args optional. **Note the order: max before min.** |
| `arch.calc(expr)` | Evaluate an Arch expression to a number, e.g. `arch.calc('a^2')`. |
| `arch.coordinate(pointName, 'x'\|'y')` | Coordinate of a point (exact name, case-sensitive). `arch.coordinate(0,'x')` gives the x of the canvas center. |
| `arch.create(expr)` *(async)* | Add an object, same syntax as script lines. |
| `arch.createfunc(expr, h, s, b, a, visible, thickness)` / `arch.creategeo(...)` *(async)* | Add a curve / geometry object with color (HSB 0..100, `a` = transparency). **Pass `visible` as 1**; anything else hides it. |
| `arch.geosetting(name, h, s, b, a, visible, thickness)` *(async)* | Restyle a geometry object (`visible` 1/0). |
| `arch.setcolor(reference, h, s, b, a)` | Recolor any object by name or auto-number. |
| `arch.objects.list()` / `.get(ref)` / `.style(ref, {color, visible, thickness})` / `.remove(ref)` | Inspect/style objects. `thickness` accepts numbers (0..20) or expression strings; color `{h,s,b,a}` components accept numbers or expression strings (a = transparency, 0 opaque). Regression styles remain numeric. |
| `arch.deletefunc(id)` / `arch.deletegeo(name)` / `arch.clearall()` *(async)* | Delete objects. |
| `arch.txt(content, h, s, b, a, fontSize, x1, y1, x2, y2)` *(async)* | Add a text box from (x1,y1) top-left to (x2,y2). |
| `arch.edittxt(oldContent, newContent, h, s, b, a, fontSize, x1, y1, x2, y2)` *(async)* | Change a text box found by its current content; pass `undefined` to keep a field. |
| `arch.deletetxt(content)` *(async)* | Remove text boxes with that content. |
| `arch.setcanvas(x, y, zoom)` | Center the 2D view on (x,y) at `zoom` pixels per unit. |
| `arch.setview({center:{x,y}, unit})` / `arch.getview()` | View control (also `dimension: '2d'\|'3d'`). |
| `arch.setcamera({azimuth, elevation})` / `arch.rotatecamera(right, up)` | 3D camera, degrees. |
| `arch.setsetting(name, value)` / `arch.getsetting(name)` | Settings such as `showAxes`, `gridStyle`, `smartColorInversion` (2D only). |
| `arch.message(text, seconds)` | Show a short message. |
| `arch.pencolor(h,s,b,a)`, `arch.penthickness(t)`, `arch.pendown()`, `arch.penposition(x,y)`, `arch.penup()`, `arch.clearpen()` | Turtle-style drawing in graph coordinates (not saved with the file). |
| `arch.fill(n, x1,y1, …, xn,yn, h,s,b,a)` | Filled polygon with the pen layer. |

## Common mistakes
1. Referring to `func1`/`eq1` by guessing: use `ref=`.
2. Name clashes from case-insensitivity (`A` vs `a`, `F` vs `f`), or with polyeq's auto-created vertices.
3. Using an object before creating it (`circle(c,C,P)` needs P first).
4. Radians in `rotate` (use 90, not pi/2); degrees in `sin`.
5. `point(P,c,90)` on a circle: u is a fraction, so 90 means 90 full turns. Use 0.25 for the top.
6. `*range(...)` instead of `+range(...)`.
7. Integer angles on a `polyeq` without the 4th arg switch to vertex mode.
8. Expecting a slider from `a=2*pi`: write `a=6.283` or set min/max on a literal.
9. Unsupported notation such as `|x|` or postfix factorial. Numeric conditions/remainder are supported on the RHS, but do not paste arbitrary JavaScript statements into math expressions.
10. Chained inequalities or several relations on one line.
11. `frame=` without an `@frames` line (it has no effect), or expecting frame 0 to hide framed objects.
12. `arch.createfunc(...)` without `visible` = 1, or `valuesetting` with min and max swapped.
13. Creating objects inside `@script` that the scene script already creates (duplicates on every Run).
14. User-function parameters are case-insensitive too (`f(r,R)=...` clashes), and constants `e`/`pi` cannot be parameter names; coordinate parameters may auto-create graphs; `max` and `min` take exactly two arguments (nest them).
15. Writing a parametric range that uses its own parameter (`(cos(u),sin(u),u,0,u)`), or one with min ≥ max.
16. Calling an `@operator` inside a 3D surface: it works, but meshing becomes very slow.
17. The old `length`/`angle` label bug with points created after curves or built-in `O` is fixed in the bundled engine. No point-order/origin workaround is needed; measurement names still are not ordinary numeric variables.
