export const boardVertexShader = `#version 300 es
layout(location=0) in vec3 aPoint;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUV;
layout(location=3) in vec3 aCenter;
layout(location=4) in vec3 aX;
layout(location=5) in vec3 aY;
layout(location=6) in vec3 aZ;
layout(location=7) in vec3 aColor;
layout(location=8) in float aVertex;
layout(location=9) in vec4 aGraphic;
layout(location=10) in vec2 aFractions;
layout(location=11) in vec3 aSecondColor;
uniform mat4 uCamera;
flat out vec3 vColor;
flat out int vVertex;
flat out vec4 vGraphic;
flat out vec2 vFractions;
flat out vec3 vSecondColor;
out vec3 vNormal;
out vec2 vUV;
out vec2 vLocal;
void main() {
  mat3 axes = mat3(aX, aY, aZ);
  gl_Position = uCamera * vec4(aCenter + axes * aPoint, 1.);
  vNormal = axes * (aNormal / vec3(dot(aX, aX), dot(aY, aY), dot(aZ, aZ)));
  vColor = aColor;
  vVertex = int(aVertex);
  vGraphic = aGraphic;
  vFractions = aFractions;
  vSecondColor = aSecondColor;
  vUV = aUV;
  vLocal = aPoint.xy;
}
`;

export const boardFragmentShader = `#version 300 es
precision highp float;
precision highp int;
uniform bool uPick;
uniform bool uCircle;
uniform sampler2D uArtwork;
flat in vec3 vColor;
flat in int vVertex;
flat in vec4 vGraphic;
flat in vec2 vFractions;
flat in vec3 vSecondColor;
in vec3 vNormal;
in vec2 vUV;
in vec2 vLocal;
out vec4 fragment;
void main() {
  vec3 color = vColor;
  float opacity = 1.;
  if (uCircle) {
    float radius = length(vLocal);
    float edge = max(.5 * fwidth(radius), 1e-5);
    opacity = 1. - smoothstep(1. - edge, 1. + edge, radius);
    if (opacity <= 0.) discard;
  }
  if (vFractions.x >= 0.) {
    float sector = fract(atan(vLocal.x, vLocal.y) / 6.2831853 + 1.);
    if (sector > vFractions.x + vFractions.y) discard;
    color = sector < vFractions.x ? color : vSecondColor;
  }
  if (uPick) {
    fragment = vec4(vec3(vVertex & 255, (vVertex >> 8) & 255, (vVertex >> 16) & 255) / 255., 1.);
    return;
  }
  if (vGraphic.z > 0.) {
    vec4 artwork = texture(uArtwork, vGraphic.xy + vUV * vGraphic.zw);
    if (artwork.a < .35) discard;
    fragment = vec4(color * artwork.rgb, artwork.a);
    return;
  }
  vec3 light = normalize(vec3(-.42, -.35, .83));
  float diffuse = max(0., dot(normalize(vNormal), light));
  fragment = vec4(color * (.62 + .38 * diffuse), opacity);
}
`;
