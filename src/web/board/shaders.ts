export const boardVertexShader = `#version 300 es
layout(location=0) in vec3 aPoint;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUV;
layout(location=3) in vec3 aCenter;
layout(location=4) in vec3 aX;
layout(location=5) in vec3 aY;
layout(location=6) in vec3 aZ;
layout(location=7) in vec3 aColor;
layout(location=8) in uvec3 aVertex;
layout(location=9) in vec4 aGraphic;
layout(location=10) in float aBillboardDepth;
uniform mat4 uCamera;
flat out vec3 vColor;
flat out uvec3 vVertex;
flat out vec4 vGraphic;
out vec3 vNormal;
out vec2 vUV;
out vec2 vLocal;
void main() {
  mat3 axes = mat3(aX, aY, aZ);
  vec3 local = axes * aPoint;
  if (aBillboardDepth >= 0.) {
    // The first two rows contain the scaled camera right and up vectors.
    // Use their lengths so the glyph stays upright under every rotation.
    mat4 rows = transpose(uCamera);
    vec2 scale = vec2(length(rows[0].xyz), length(rows[1].xyz));
    vec4 center = uCamera * vec4(aCenter, 1.);
    vec3 towardEye = -rows[3].xyz;
    // Test depth at the front of the piece, but project its center and
    // radius at the vertex. This keeps the visible and pick passes aligned.
    vec4 front = uCamera * vec4(aCenter + towardEye * (aBillboardDepth + local.z), 1.);
    front.xy = (center.xy + local.xy * scale) * (front.w / max(center.w, 1e-6));
    gl_Position = front;
  } else {
    gl_Position = uCamera * vec4(aCenter + local, 1.);
  }
  vNormal = axes * (aNormal / vec3(dot(aX, aX), dot(aY, aY), dot(aZ, aZ)));
  vColor = aColor;
  vVertex = aVertex;
  vGraphic = aGraphic;
  vUV = aUV;
  vLocal = aPoint.xy;
}
`;

export const boardFragmentShader = `#version 300 es
precision highp float;
precision highp int;
uniform bool uPick;
uniform bool uTranslucent;
uniform float uInnerRadius;
uniform sampler2D uArtwork;
flat in vec3 vColor;
flat in uvec3 vVertex;
flat in vec4 vGraphic;
in vec3 vNormal;
in vec2 vUV;
in vec2 vLocal;
layout(location=0) out vec4 fragment;
layout(location=1) out uvec4 pick;
void main() {
  vec3 color = vColor;
  float opacity = 1.;
  if (uInnerRadius >= 0.) {
    float radius = length(vLocal);
    float edge = max(.5 * fwidth(radius), 1e-5);
    opacity = 1. - smoothstep(1. - edge, 1. + edge, radius);
    if (uInnerRadius > 0.) {
      opacity *= smoothstep(uInnerRadius - edge, uInnerRadius + edge, radius);
    }
    if (opacity <= 0.) discard;
    // A partially covered pixel must not write depth before the object behind
    // it is drawn. Picking still uses the whole visible footprint in one pass.
    if (!uPick && (opacity < 1.) != uTranslucent) discard;
  }
  if (uPick) {
    pick = uvec4(vVertex, 0u);
    return;
  }
  if (vGraphic.z > 0.) {
    // Favor the finer level slightly to keep small character strokes distinct.
    vec4 artwork = texture(uArtwork, vGraphic.xy + vUV * vGraphic.zw, -.4);
    if (!uTranslucent && artwork.a < .35) discard;
    fragment = vec4(color * artwork.rgb, artwork.a);
    return;
  }
  vec3 light = normalize(vec3(-.42, -.35, .83));
  float diffuse = max(0., dot(normalize(vNormal), light));
  fragment = vec4(color * (.62 + .38 * diffuse), opacity);
}
`;
