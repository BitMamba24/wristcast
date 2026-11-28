# Headless Blender: smooth the WebXR generic hand (MIT) with one subdivision level and
# export it for the game. Run:
#   /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/assets/hand.py -- <in.glb> <out.glb> [preview.png]
import bpy, sys, math
argv = sys.argv[sys.argv.index('--') + 1:]
src, dst = argv[0], argv[1]
preview = argv[2] if len(argv) > 2 else None
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
mesh = next(o for o in bpy.context.scene.objects if o.type == 'MESH')
bpy.context.view_layer.objects.active = mesh
bpy.ops.object.shade_smooth()
# UVs are unused (the skin is shaded procedurally); dropping them avoids seam splits.
while mesh.data.uv_layers:
    mesh.data.uv_layers.remove(mesh.data.uv_layers[0])
sub = mesh.modifiers.new('Subdiv', 'SUBSURF')
sub.levels = 1
sub.render_levels = 1
# Subdivision before the armature so the exported weights are interpolated.
while mesh.modifiers[0].name != 'Subdiv':
    bpy.ops.object.modifier_move_up(modifier='Subdiv')
print('modifiers', [m.type for m in mesh.modifiers])
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_apply=True, export_skins=True,
                          export_animations=False, export_materials='EXPORT', export_yup=True, export_texcoords=False)
if preview:
    scn = bpy.context.scene
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scn.collection.objects.link(cam)
    import mathutils
    bb = [mesh.matrix_world @ mathutils.Vector(c) for c in mesh.bound_box]
    ctr = sum(bb, mathutils.Vector()) / 8
    cam.location = ctr + mathutils.Vector((0.0, -0.35, 0.12))
    cam.rotation_euler = (ctr - cam.location).to_track_quat('-Z', 'Y').to_euler()
    scn.camera = cam
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.rotation_euler = (0.8, 0.2, 0.5)
    scn.collection.objects.link(sun)
    scn.render.engine = 'BLENDER_WORKBENCH'
    scn.render.resolution_x = 800
    scn.render.resolution_y = 800
    scn.render.filepath = preview
    bpy.ops.render.render(write_still=True)
