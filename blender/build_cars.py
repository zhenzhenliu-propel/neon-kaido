"""
Neon Kaido - procedural car factory for Blender 4.2 (run headless).

    Blender -b --factory-startup -P blender/build_cars.py -- <out.glb> [preview.png]

Every vehicle is lofted from a side profile, a plan-view width curve and a
spline cross-section, then subdivided, cut for wheel arches with an exact
boolean, and dressed with shrink-wrapped lights, trim and aero parts.
Nothing is imported: all geometry is generated here.
Axes: +X forward, +Y left, +Z up (glTF export converts to Y-up).
"""
import bpy, bmesh, math, sys
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = argv[0] if argv else "/tmp/cars.glb"
PREVIEW = argv[1] if len(argv) > 1 else None

# ---------------------------------------------------------------- utilities
def lerp(a, b, t): return a + (b - a) * t
def clamp(v, a, b): return max(a, min(b, v))
def smooth(t): t = clamp(t, 0, 1); return t * t * (3 - 2 * t)

def interp(points, x):
    """Piecewise-linear lookup on a list of (x, v) sorted by x."""
    if x <= points[0][0]: return points[0][1]
    for (x0, v0), (x1, v1) in zip(points, points[1:]):
        if x <= x1:
            t = (x - x0) / (x1 - x0) if x1 != x0 else 0
            return lerp(v0, v1, t)
    return points[-1][1]

def smoothed(fn, xs, iters=6):
    vals = [fn(x) for x in xs]
    for _ in range(iters):
        vals = [vals[0]] + [(vals[i - 1] + 2 * vals[i] + vals[i + 1]) / 4 for i in range(1, len(vals) - 1)] + [vals[-1]]
    return vals

def catmull(p0, p1, p2, p3, t):
    t2, t3 = t * t, t * t * t
    return tuple(0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
                 for a, b, c, d in zip(p0, p1, p2, p3))

MATS = {}
def mat(name, color, metal=0.0, rough=0.5, emit=None):
    if name in MATS: return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Metallic"].default_value = metal
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = 4.0
    MATS[name] = m
    return m

PAINT = lambda: mat("Paint", (0.6, 0.05, 0.05), 0.4, 0.25)
GLASS = lambda: mat("Glass", (0.02, 0.025, 0.03), 0.0, 0.03)
BLACK = lambda: mat("Trim", (0.015, 0.015, 0.016), 0.0, 0.6)
CHROME = lambda: mat("Chrome", (0.9, 0.9, 0.92), 1.0, 0.12)
HEAD = lambda: mat("HeadLight", (0.9, 0.95, 1.0), 0.0, 0.1, (1.0, 0.97, 0.9))
TAIL = lambda: mat("TailLight", (0.5, 0.0, 0.0), 0.0, 0.15, (1.0, 0.02, 0.01))
AMBER = lambda: mat("Indicator", (0.6, 0.3, 0.0), 0.0, 0.2, (1.0, 0.45, 0.0))
RUBBER = lambda: mat("Rubber", (0.02, 0.02, 0.02), 0.0, 0.85)
RIM = lambda: mat("Rim", (0.55, 0.56, 0.58), 1.0, 0.25)
DISC = lambda: mat("Disc", (0.3, 0.3, 0.3), 1.0, 0.45)
CALIPER = lambda: mat("Caliper", (0.75, 0.05, 0.03), 0.2, 0.4)
CARBON = lambda: mat("Carbon", (0.03, 0.03, 0.035), 0.3, 0.3)
PLATE = lambda: mat("Plate", (0.85, 0.85, 0.8), 0.0, 0.4)
SIGN = lambda: mat("TaxiSign", (1.0, 0.85, 0.3), 0.0, 0.3, (1.0, 0.7, 0.2))

def link(obj, parent):
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    return obj

def mesh_obj(name, bm, parent, mats):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    for m in mats: me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    return link(ob, parent)

def activate(ob):
    for o in bpy.context.view_layer.objects: o.select_set(False)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)

def apply_mods(ob):
    activate(ob)
    for m in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)

def box(name, parent, size, loc, material, bevel=0.01, rot=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    ob = mesh_obj(name, bm, parent, [material])
    ob.location = loc
    ob.rotation_euler = rot
    if bevel > 0:
        md = ob.modifiers.new("bevel", "BEVEL"); md.width = bevel; md.segments = 2
        apply_mods(ob)
    shade(ob, 45)
    return ob

def cyl(name, parent, r, depth, loc, material, axis="Y", segs=24, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=r, radius2=r, depth=depth)
    ob = mesh_obj(name, bm, parent, [material])
    ob.location = loc
    if rot: ob.rotation_euler = rot
    elif axis == "Y": ob.rotation_euler = (math.pi / 2, 0, 0)
    elif axis == "X": ob.rotation_euler = (0, math.pi / 2, 0)
    shade(ob, 40)
    return ob

def shade(ob, angle):
    for p in ob.data.polygons: p.use_smooth = True
    activate(ob)
    try:
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))
    except Exception:
        pass

# ---------------------------------------------------------------- body loft
def build_body(spec, root):
    L = spec["L"]; half = L / 2
    top = spec["top"]; plan = spec["plan"]; zb_pts = spec["bottom"]
    belt0 = spec["belt"]; crown = spec.get("crown", 0.04); rw_ratio = spec["roof"]
    n_exp = spec.get("box", 1.0)

    N = 96
    xs = [-half + L * (1 - math.cos(math.pi * i / (N - 1))) / 2 for i in range(N)]
    ztop = smoothed(lambda x: interp(top, x), xs, 4)
    wid = smoothed(lambda x: interp(plan, x), xs, 6)
    zbot = smoothed(lambda x: interp(zb_pts, x), xs, 6)
    beltv = smoothed(lambda x: min(interp(spec.get("belt_pts", [(-half, belt0), (half, belt0)]), x), interp(top, x) - crown), xs, 6)

    rings = []
    cabin = []
    for i, x in enumerate(xs):
        zt, w, zb, belt = ztop[i], wid[i], zbot[i], beltv[i]
        belt = min(belt, zt - crown)
        hb = belt - zb
        c = smooth((zt - belt - crown) / 0.14)
        cabin.append(c)
        rw = w * rw_ratio
        P = [
            (0.0, zb),
            (w * 0.82, zb),
            (w, zb + 0.38 * hb),
            (w * (0.99 - 0.01 * n_exp), belt - 0.03),
            (w * 0.94, belt + 0.01),
            (lerp(w * 0.62, rw, c), lerp(belt + crown * 0.85, zt - 0.06, c)),
            (0.0, zt),
        ]
        ext = [(-P[1][0], P[1][1])] + P + [(-P[5][0], P[5][1])]
        pts = []
        SEG = 4
        for s in range(len(P) - 1):
            for k in range(SEG):
                pts.append(catmull(ext[s], ext[s + 1], ext[s + 2], ext[s + 3], k / SEG))
        pts.append(P[-1])
        ring = [(x, y, z) for (y, z) in pts] + [(x, -y, z) for (y, z) in reversed(pts[1:-1])]
        rings.append(ring)

    # round the nose and tail by shrinking a few extra sections inwards
    def shrink(ring, dx, s):
        cy = 0; cz = sum(p[2] for p in ring) / len(ring)
        return [(p[0] + dx, p[1] * s, cz + (p[2] - cz) * (0.5 + 0.5 * s)) for p in ring]
    front = [shrink(rings[-1], d, s) for d, s in ((0.015, 0.96), (0.03, 0.88), (0.04, 0.7))]
    back = [shrink(rings[0], -d, s) for d, s in ((0.015, 0.96), (0.03, 0.88), (0.04, 0.7))]
    all_rings = list(reversed(back)) + rings + front

    bm = bmesh.new()
    vrings = [[bm.verts.new(p) for p in r] for r in all_rings]
    M = len(vrings[0])
    for a, b in zip(vrings, vrings[1:]):
        for j in range(M):
            bm.faces.new((a[j], a[(j + 1) % M], b[(j + 1) % M], b[j]))
    bm.faces.new(list(reversed(vrings[0])))
    bm.faces.new(vrings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    body = mesh_obj("body", bm, root, [PAINT(), GLASS(), BLACK()])

    sub = body.modifiers.new("sub", "SUBSURF"); sub.levels = 1; sub.render_levels = 1
    apply_mods(body)

    # profile lookups for material rules
    def look(arr, x):
        if x <= xs[0]: return arr[0]
        if x >= xs[-1]: return arr[-1]
        for i in range(len(xs) - 1):
            if xs[i] <= x <= xs[i + 1]:
                t = (x - xs[i]) / (xs[i + 1] - xs[i])
                return lerp(arr[i], arr[i + 1], t)
    cab_x = [x for x, c in zip(xs, cabin) if c > 0.55]
    xa, xb = (min(cab_x), max(cab_x)) if cab_x else (0, 0)
    pill_f = spec.get("a_pillar", 0.16); pill_r = spec.get("c_pillar", 0.2)
    for p in body.data.polygons:
        x, y, z = p.center
        n = p.normal
        zt = look(ztop, x); bt = look(beltv, x); w = look(wid, x); c = look(cabin, x)
        idx = 0
        if c > 0.55 and z > bt + 0.045 and z < zt - 0.035:
            side = abs(n.y) > 0.5 and xa + pill_r < x < xb - pill_f and z < zt - 0.08
            wind = n.x > 0.3 and abs(y) < w * rw_ratio * 0.86
            rear = n.x < -0.3 and abs(y) < w * rw_ratio * 0.8 and spec.get("rear_glass", True)
            if side or wind or rear: idx = 1
        if z < look(zbot, x) + 0.05: idx = 2
        p.material_index = idx

    # wheel arches: exact boolean against cylinders
    r = spec["r"]
    cutters = []
    for wx in (spec["wf"], spec["wr"]):
        cu = cyl("arch", root, r * 1.13, spec["W"] * 1.4, (wx, 0, r * 0.98), BLACK(), segs=40)
        cutters.append(cu)
    bm = bmesh.new()
    for cu in cutters:
        tmp = bmesh.new(); tmp.from_mesh(cu.data)
        bmesh.ops.transform(tmp, matrix=cu.matrix_basis, verts=tmp.verts)
        me = bpy.data.meshes.new("t"); tmp.to_mesh(me); tmp.free()
        bm.from_mesh(me)
    cut = mesh_obj("cutters", bm, None, [BLACK()])
    for cu in cutters: bpy.data.objects.remove(cu)
    md = body.modifiers.new("arches", "BOOLEAN")
    md.operation = "DIFFERENCE"; md.solver = "EXACT"; md.object = cut
    md.material_mode = "TRANSFER"
    apply_mods(body)
    bpy.data.objects.remove(cut)
    shade(body, 32)

    return dict(xs=xs, ztop=ztop, wid=wid, belt=beltv, zbot=zbot, look=look, xa=xa, xb=xb, body=body)

def wrap_onto(ob, target, offset=0.006):
    md = ob.modifiers.new("wrap", "SHRINKWRAP")
    md.target = target; md.wrap_method = "PROJECT"; md.use_negative_direction = True
    md.use_positive_direction = True; md.offset = offset
    md.use_project_x = True
    apply_mods(ob)

def decal(name, parent, target, w, h, loc, material, facing, sub=6, offset=0.006):
    """A subdivided card projected along X onto the body surface."""
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=sub, y_segments=max(2, sub // 3), size=0.5)
    for v in bm.verts:
        v.co = Vector((0, v.co.x * w * 2, v.co.y * h * 2))
    ob = mesh_obj(name, bm, parent, [material])
    ob.location = loc
    ob.location.x += 0.4 * facing
    md = ob.modifiers.new("wrap", "SHRINKWRAP")
    md.target = target; md.wrap_method = "PROJECT"
    md.use_project_x = True; md.use_negative_direction = True; md.use_positive_direction = True
    md.offset = offset
    md.cull_face = "OFF"
    apply_mods(ob)
    sol = ob.modifiers.new("solid", "SOLIDIFY"); sol.thickness = 0.012
    apply_mods(ob)
    shade(ob, 50)
    return ob

# ---------------------------------------------------------------- vehicle
def build_car(name, spec):
    root = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(root)
    info = build_body(spec, root)
    body = info["body"]; look = info["look"]
    half = spec["L"] / 2
    W = spec["W"] / 2

    # head & tail lights
    hx = half - 0.06
    hz = look(info["belt"], half - 0.3) - spec.get("head_drop", 0.08)
    hw = look(info["wid"], half - 0.25)
    for s in (1, -1):
        decal("headlight", root, body, spec.get("head_w", 0.17), spec.get("head_h", 0.045),
              (hx, s * (hw - 0.27), hz), HEAD(), 1)
        decal("indicator", root, body, 0.05, 0.02, (hx, s * (hw - 0.07), hz - 0.02), AMBER(), 1, sub=3)
    tz = look(info["belt"], -half + 0.3) - spec.get("tail_drop", 0.06)
    tw = look(info["wid"], -half + 0.25)
    if spec.get("tail_bar"):
        decal("taillight", root, body, tw - 0.12, 0.03, (-half + 0.06, 0, tz), TAIL(), -1, sub=16)
    else:
        for s in (1, -1):
            decal("taillight", root, body, 0.16, 0.05, (-half + 0.06, s * (tw - 0.28), tz), TAIL(), -1)
    # grille / intake and plate
    gz = look(info["zbot"], half - 0.1) + 0.14
    decal("grille", root, body, spec.get("grille_w", 0.45), 0.07, (half, 0, gz), BLACK(), 1, sub=8)
    decal("plate", root, body, 0.17, 0.05, (-half, 0, tz - 0.2), PLATE(), -1, sub=4)

    # mirrors
    mx = info["xb"] - 0.05
    mz = look(info["belt"], mx) + 0.07
    mw = look(info["wid"], mx)
    for s in (1, -1):
        box("mirror", root, (0.12, 0.07, 0.07), (mx, s * (mw + 0.02), mz), PAINT(), 0.02)
        box("mirror_arm", root, (0.05, 0.08, 0.02), (mx + 0.02, s * (mw - 0.03), mz - 0.03), BLACK(), 0.005)

    # aero
    zb = spec["bottom"][len(spec["bottom"]) // 2][1]
    if spec.get("sporty", True):
        box("splitter", root, (0.18, W * 1.75, 0.025), (half - 0.07, 0, look(info["zbot"], half - 0.08) - 0.01), CARBON(), 0.01)
        box("diffuser", root, (0.25, W * 1.5, 0.04), (-half + 0.12, 0, look(info["zbot"], -half + 0.12) + 0.01), CARBON(), 0.01)
        for s in ():
            box("skirt", root, (spec["wf"] - spec["wr"] - spec["r"] * 2.3, 0.06, 0.05),
                ((spec["wf"] + spec["wr"]) / 2, s * (W - 0.02), zb + 0.02), CARBON(), 0.012)
        for s in spec.get("exhaust", (0.35, -0.35)):
            cyl("exhaust", root, 0.045, 0.16, (-half - 0.02, s, look(info["zbot"], -half + 0.1) + 0.07), CHROME(), axis="X", segs=16)
    wing = spec.get("wing")
    if wing:
        wx, wz, ww = wing
        deck = look(info["ztop"], wx)
        box("wing", root, (0.28, ww, 0.025), (wx, 0, deck + wz), CARBON(), 0.01, rot=(0, math.radians(-6), 0))
        for s in (1, -1):
            box("wing_post", root, (0.08, 0.02, wz), (wx + 0.02, s * ww * 0.32, deck + wz / 2), CARBON(), 0.004)
            box("wing_plate", root, (0.32, 0.012, 0.12), (wx, s * ww / 2, deck + wz), CARBON(), 0.004)
    elif spec.get("ducktail"):
        dx = -half + 0.25
        box("ducktail", root, (0.12, look(info["wid"], dx) * 1.6, 0.03), (dx, 0, look(info["ztop"], dx) + 0.02), PAINT(), 0.012, rot=(0, math.radians(-10), 0))
    if spec.get("taxi_sign"):
        z = max(info["ztop"]) + 0.08
        box("taxi_sign", root, (0.32, 0.12, 0.13), (-0.05, 0, z), SIGN(), 0.02)
    if spec.get("roof_rack"):
        z = max(info["ztop"])
        for x in (-1.0, 0.4):
            box("rack", root, (0.04, W * 1.6, 0.04), (x, 0, z + 0.04), BLACK(), 0.004)

    # wheel anchor empties, read by the game to place wheels
    for tag, wx in (("F", spec["wf"]), ("R", spec["wr"])):
        for s, side in ((1, "L"), (-1, "R")):
            e = bpy.data.objects.new(f"wheel_{tag}{side}", None)
            link(e, root)
            e.location = (wx, s * (W - spec.get("inset", 0.12)), spec["r"])
    root["wheel_radius"] = spec["r"]
    return root

# ---------------------------------------------------------------- wheels
def build_wheel(name, spokes, sport):
    root = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(root)
    # tyre: lathe a rounded profile around Y (unit radius, width 0.32)
    prof = []
    for i in range(13):
        a = -math.pi / 2 + math.pi * i / 12
        prof.append((0.86 + 0.14 * math.cos(a) ** 0.6 if math.cos(a) > 0 else 0.86, 0.16 * math.sin(a)))
    prof = [(0.7, -0.15)] + prof + [(0.7, 0.15)]
    bm = bmesh.new()
    segs = 40
    rings = []
    for k in range(segs):
        th = 2 * math.pi * k / segs
        rings.append([bm.verts.new((r * math.cos(th), y, r * math.sin(th))) for r, y in prof])
    for k in range(segs):
        a, b = rings[k], rings[(k + 1) % segs]
        for j in range(len(prof) - 1):
            bm.faces.new((a[j], a[j + 1], b[j + 1], b[j]))
    tyre = mesh_obj("tyre", bm, root, [RUBBER()])
    shade(tyre, 60)
    # barrel and face
    cyl("barrel", root, 0.71, 0.28, (0, 0, 0), RIM(), segs=32)
    face_y = 0.13
    cyl("rimface", root, 0.69, 0.02, (0, face_y - 0.03, 0), BLACK(), segs=32)
    cyl("hub", root, 0.16, 0.06, (0, face_y, 0), RIM(), segs=16)
    for k in range(spokes):
        a = 2 * math.pi * k / spokes
        b = box("spoke", root, (0.56, 0.05, 0.075 if sport else 0.11), (0.38 * math.cos(a), face_y - 0.005, 0.38 * math.sin(a)), RIM(), 0.012,
                rot=(0, -a, 0))
    # lip
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, segments=40, radius1=0.72, radius2=0.72, depth=0.02, cap_ends=False)
    lip = mesh_obj("lip", bm, root, [RIM()]); lip.rotation_euler = (math.pi / 2, 0, 0); lip.location = (0, face_y + 0.01, 0)
    sol = lip.modifiers.new("s", "SOLIDIFY"); sol.thickness = 0.03; apply_mods(lip)
    # brake disc and caliper (inside the spokes)
    cyl("disc", root, 0.58, 0.03, (0, -0.02, 0), DISC(), segs=32)
    box("caliper", root, (0.22, 0.09, 0.14), (-0.18, 0.05, 0.42), CALIPER() if sport else DISC(), 0.03, rot=(0, math.radians(25), 0))
    return root

# ---------------------------------------------------------------- specs
SPECS = {
    "car_kaze": dict(  # long-hood front-engine GT coupe
        L=4.48, W=1.84, r=0.335, wf=1.33, wr=-1.29, roof=0.68, belt=0.93,
        top=[(-2.24, 0.6), (-2.17, 0.86), (-1.9, 0.94), (-1.35, 0.97), (-1.0, 1.0), (-0.55, 1.24), (0.05, 1.27),
             (0.4, 1.24), (0.98, 0.95), (1.5, 0.87), (2.0, 0.76), (2.2, 0.6), (2.24, 0.45)],
        plan=[(-2.24, 0.72), (-2.05, 0.88), (-1.6, 0.92), (-1.29, 0.92), (-0.4, 0.88), (0.6, 0.88), (1.33, 0.91),
              (1.9, 0.87), (2.14, 0.79), (2.24, 0.64)],
        bottom=[(-2.24, 0.3), (-1.8, 0.17), (0, 0.14), (1.8, 0.17), (2.24, 0.24)],
        wing=(-1.95, 0.2, 1.5), head_w=0.2, tail_bar=False, exhaust=(0.42, 0.32),
    ),
    "car_raiden": dict(  # mid-engine wedge
        L=4.46, W=1.96, r=0.35, wf=1.4, wr=-1.32, roof=0.6, belt=0.84,
        belt_pts=[(-2.23, 0.95), (-1.2, 0.92), (0.4, 0.82), (2.23, 0.7)],
        top=[(-2.23, 0.58), (-2.12, 0.94), (-1.7, 0.99), (-1.15, 1.02), (-0.45, 1.13), (0.15, 1.12),
             (0.95, 0.8), (1.6, 0.69), (2.05, 0.56), (2.23, 0.38)],
        plan=[(-2.23, 0.8), (-2.0, 0.96), (-1.32, 0.98), (-0.6, 0.93), (0.4, 0.9), (1.4, 0.96), (1.95, 0.9), (2.23, 0.7)],
        bottom=[(-2.23, 0.28), (-1.8, 0.14), (0, 0.12), (1.8, 0.14), (2.23, 0.2)],
        wing=(-1.92, 0.24, 1.7), head_w=0.21, head_h=0.03, tail_bar=True, rear_glass=False,
        exhaust=(0.08, -0.08), a_pillar=0.12, c_pillar=0.3, grille_w=0.6,
    ),
    "car_hoshi": dict(  # compact rear-drive coupe
        L=4.24, W=1.78, r=0.32, wf=1.28, wr=-1.29, roof=0.69, belt=0.94,
        top=[(-2.12, 0.6), (-2.05, 0.9), (-1.7, 0.97), (-1.2, 0.99), (-0.62, 1.27), (0.2, 1.3),
             (0.85, 0.98), (1.55, 0.85), (2.02, 0.7), (2.12, 0.5)],
        plan=[(-2.12, 0.7), (-1.95, 0.86), (-1.29, 0.89), (0, 0.86), (1.28, 0.88), (1.85, 0.84), (2.12, 0.66)],
        bottom=[(-2.12, 0.3), (-1.7, 0.17), (0, 0.15), (1.7, 0.17), (2.12, 0.25)],
        ducktail=True, head_w=0.18, exhaust=(0.4, -0.4),
    ),
    "car_taxi": dict(  # boxy fleet sedan
        L=4.6, W=1.7, r=0.31, wf=1.36, wr=-1.36, roof=0.8, belt=1.02, box=2.0, crown=0.03,
        top=[(-2.3, 0.72), (-2.26, 1.0), (-1.4, 1.03), (-1.05, 1.06), (-0.7, 1.46), (0.55, 1.48),
             (0.98, 1.08), (1.4, 1.0), (2.25, 0.96), (2.3, 0.72)],
        plan=[(-2.3, 0.78), (-2.2, 0.83), (0, 0.85), (2.2, 0.84), (2.3, 0.8)],
        bottom=[(-2.3, 0.33), (-2.0, 0.2), (0, 0.18), (2.0, 0.2), (2.3, 0.3)],
        sporty=False, taxi_sign=True, head_w=0.16, head_h=0.06, grille_w=0.5,
    ),
    "car_kei": dict(  # kei box van
        L=3.4, W=1.48, r=0.27, wf=1.17, wr=-1.1, roof=0.88, belt=1.0, box=2.5, crown=0.03,
        top=[(-1.7, 0.72), (-1.68, 1.82), (0.95, 1.88), (1.4, 1.5), (1.62, 1.02), (1.7, 0.72)],
        plan=[(-1.7, 0.71), (-1.6, 0.74), (0, 0.74), (1.6, 0.74), (1.7, 0.7)],
        bottom=[(-1.7, 0.3), (-1.4, 0.2), (0, 0.18), (1.4, 0.2), (1.7, 0.28)],
        sporty=False, roof_rack=True, head_w=0.12, head_h=0.06, a_pillar=0.08, c_pillar=0.25,
        head_drop=0.25, tail_drop=0.3, grille_w=0.35, inset=0.1,
    ),
}

# ---------------------------------------------------------------- main
bpy.ops.wm.read_factory_settings(use_empty=True)
roots = []
for i, (name, spec) in enumerate(SPECS.items()):
    r = build_car(name, spec)
    roots.append(r)
w1 = build_wheel("wheel_sport", 10, True)
w2 = build_wheel("wheel_basic", 6, False)

bpy.ops.object.select_all(action="SELECT")
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", use_selection=False, export_apply=True,
                          export_yup=True, export_extras=True, export_materials="EXPORT")
print("EXPORTED", OUT)

if PREVIEW:
    # lay vehicles out in a row and render a workbench preview for review
    for i, r in enumerate(roots):
        r.location = (0, i * 2.6 - 5.2, 0)
        r.rotation_euler = (0, 0, 0)
        for tag in ("FL", "FR", "RL", "RR"):
            anchor = next(c for c in r.children if c.name.startswith("wheel_" + tag))
            w = (w1 if i < 3 else w2).copy()
            bpy.context.scene.collection.objects.link(w)
            for c in (w1 if i < 3 else w2).children:
                cc = c.copy(); bpy.context.scene.collection.objects.link(cc); cc.parent = w
            w.parent = r
            w.location = anchor.location
            w.scale = (r["wheel_radius"],) * 3
            w.scale = (r["wheel_radius"], r["wheel_radius"] * (1 if tag[1] == "L" else -1), r["wheel_radius"])
    w1.location = (3, -8, 0.4); w2.location = (3, -9.5, 0.4)
    scn = bpy.context.scene
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    scn.collection.objects.link(cam)
    cam.location = (9.5, -11, 4.2)
    cam.rotation_euler = (math.radians(72), 0, math.radians(38))
    cam.data.lens = 40
    scn.camera = cam
    scn.render.engine = "BLENDER_WORKBENCH"
    scn.display.shading.light = "STUDIO"
    scn.display.shading.color_type = "MATERIAL"
    scn.display.shading.show_cavity = True
    scn.display.shading.show_shadows = True
    scn.render.resolution_x = 1600; scn.render.resolution_y = 900
    scn.render.filepath = PREVIEW
    bpy.ops.render.render(write_still=True)
    # second, front three-quarter close-up of the hero
    cam.location = (7.2, 3.6, 1.9)
    cam.rotation_euler = (math.radians(80), 0, math.radians(117))
    for i, r in enumerate(roots):
        r.hide_render = i != 0
        for c in r.children_recursive: c.hide_render = i != 0
    roots[0].location = (0, 0, 0)
    scn.render.filepath = PREVIEW.replace(".png", "_hero.png")
    bpy.ops.render.render(write_still=True)
    print("PREVIEW", PREVIEW)
