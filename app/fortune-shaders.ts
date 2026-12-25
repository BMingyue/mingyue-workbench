export const vertexSource = `#version 300 es
precision highp float;
layout(location=0) in vec3 point;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 decal;
uniform vec4 camera; // target x, target y, half height, aspect ratio
uniform vec4 pose;   // lateral translation, lift, roll, pitch
uniform float yaw;
uniform vec3 tip;
uniform vec3 angles;
uniform int piece;   // -1 table shadow, 0 barrel, 1..32 slips

out vec3 worldNormal;
out vec3 eye;
out vec2 uv;
out float localHeight;
out float radius;

mat2 turn(float angle) {
  float s = sin(angle), c = cos(angle);
  return mat2(c,s,-s,c);
}
vec3 localRotation(vec3 v) {
  v.xz = turn(angles.y) * v.xz;
  v.xy = turn(angles.z) * v.xy;
  v.yz = turn(angles.x) * v.yz;
  return v;
}
vec3 barrelRotation(vec3 v) {
  v.xz = turn(yaw) * v.xz;
  v.xy = turn(pose.z) * v.xy;
  v.yz = turn(pose.w) * v.yz;
  return v;
}
void main() {
  vec3 p = point;
  vec3 n = normal;
  uv = decal;
  if (piece > 0) {
    p = localRotation(p) + tip;
    n = localRotation(n);
  }
  localHeight = p.y;
  radius = length(p.xz);
  if (piece >= 0) {
    p = barrelRotation(p);
    p.y += pose.y;
    n = barrelRotation(n);
  }
  p.x += pose.x;

  worldNormal = n;
  vec3 focus = vec3(camera.xy,0.);
  vec3 direction = normalize(vec3(0.,.205,1.));
  eye = focus + direction * 17. - p;
  float distanceToLens = dot(eye, direction);
  vec2 projected = vec2(p.x - focus.x, dot(p.yz - focus.yz, vec2(direction.z,-direction.y)));
  gl_Position = vec4(projected * (17. / camera.z) / vec2(camera.w,1.), distanceToLens - 12., distanceToLens);
}
`;

export const fragmentSource = `#version 300 es
precision highp float;
precision highp int;

in vec3 worldNormal;
in vec3 eye;
in vec2 uv;
in float localHeight;
in float radius;
uniform sampler2D atlas;
uniform sampler2D grain;
uniform int piece;
uniform vec4 pose;
uniform float lift;
out vec4 result;

float noiseAt(vec2 p) {
  return texture(grain, p / 256.).r - .5;
}
float square(float x) {return x*x;}

// Broad window, lattice muntins and warm bounce from the altar, reflected in the varnish.
vec3 lighting(vec3 reflection, float roughness) {
  vec2 xy = reflection.xy;
  float blur = .04 + roughness;
  float left = smoothstep(.06,.5,reflection.z + .18)
    * (1. - smoothstep(.105 - blur,.105 + blur,abs(xy.x + .86)))
    * (1. - smoothstep(.5 - blur,.5 + blur,abs(xy.y - .18)));
  float panes = .85 - .36*exp(-square((xy.x+.84)/.024))
                    - .25*exp(-square((xy.y-.14)/.043));
  float rim = exp(-square((reflection.z+.78)/(.085+blur))) * max(0.,-xy.x);
  float candle = exp(-square((reflection.z-.36)/(.085+blur))) * max(0.,xy.x)
    * exp(-square((xy.y-.06)/.48));
  float ceiling = smoothstep(.68,1.,xy.y);
  return vec3(1.,.96,.82)*(left*panes + .8*rim + .42*ceiling)
       + vec3(1.,.54,.22)*candle*.8;
}

void main() {
  if (piece < 0) {
    vec2 p = uv;
    float contact = 1. - smoothstep(.87,1.09+pose.y,length(p));
    float diffuse = exp(-dot(p,p)*.66);
    vec2 castShadow = (p - vec2(1.15,-.25)) / vec2(2.1,.94);
    float strength = .97*contact*exp(-pose.y*5.) + .58*diffuse + .56*exp(-dot(castShadow,castShadow));
    float bounce = exp(-square(p.x/.88)) * smoothstep(.83,1.5,p.y) * exp(-.55*p.y);
    result = vec4(mix(vec3(.027,.009,.006),vec3(.27,.033,.016),smoothstep(.0,.2,bounce)),
                  min(.97,strength + bounce));
    return;
  }

  bool slip = piece > 0;
  vec2 wood = uv + vec2(float(piece)*3.41, .0);
  float warp = noiseAt(wood*vec2(3.,1.9))*.025 + noiseAt(wood*vec2(11.,3.))*.007;
  wood.x += warp;
  float bands = noiseAt(wood*vec2(23.,1.8));
  float fibers = noiseAt(wood*vec2(133.,6.));
  float pores = noiseAt(wood*vec2(195.,46.));
  float flecks = noiseAt(wood*vec2(181.,213.));
  float grainValue = bands*.235 + fibers*.22 + pores*.14 + flecks*.077;
  grainValue += .04*sin(wood.x*61. + bands*1.7 + wood.y*1.9);
  float roughness = .05 + .055*bands + .04*fibers;
  vec3 n = normalize(worldNormal + vec3(.032*pores,.018*flecks,.009*fibers));
  vec3 v = normalize(eye);
  vec3 reflected = reflect(-v,n);
  float facing = clamp(dot(n,v),0.,1.);
  float diffuse = max(dot(n,normalize(vec3(-.72,.65,.57))),0.);
  float backLight = max(dot(n,normalize(vec3(.84,.48,-.41))),0.);
  float fresnel = .06 + .88*pow(1.-facing,4.);
  vec3 light = lighting(reflected,roughness);
  float ao;
  float foil;
  vec3 stain;
  if (slip) {
    float hole = length(uv - vec2(0.,.55));
    if (hole < .022) discard;
    float edge = smoothstep(.104,.123,abs(uv.x));
    float wear = (1.-smoothstep(0.,.014,uv.y)) + .33*edge;
    float variation = fract(sin(float(piece)*17.13)*145.23);
    stain = mix(vec3(.39,.067,.044),vec3(.66,.14,.076),variation);
    stain += vec3(.25,.12,.055)*wear;
    stain *= .34 + .66*smoothstep(.022,.032,hole);
    ao = mix(.28,1.,smoothstep(3.86,5.49,localHeight));
    ao *= .82 + .18*variation;
    ao = mix(ao,1.,smoothstep(.28,1.,lift));
    stain = mix(stain,vec3(.55,.085,.051),smoothstep(.28,1.,lift));
    vec2 pos = vec2((float(piece)-.5)*64. + uv.x*256.,1156. + (uv.y-.68)*275.);
    foil = texture(atlas,pos/2048.).r * step(.64,uv.y) * step(uv.y,2.6);
    foil *= 1. - edge;
  } else {
    float height = uv.y;
    ao = .46 + .54*smoothstep(0.,.37,height);
    ao *= .48 + .52*smoothstep(-.9,-.08,n.y);
    ao *= mix(.21,1.,max(smoothstep(3.93,4.05,height),step(.9,radius)));
    stain = vec3(.53,.057,.042);
    float cut = min(abs(height-2.912),abs(height-2.974));
    cut = min(cut,min(abs(height-.263),abs(height-3.29)));
    stain *= .46+.54*smoothstep(0.,.023,cut);
    vec2 pos = vec2(512.+uv.x*584.,(2.94-height)*564.);
    foil = texture(atlas,clamp(pos,vec2(0.),vec2(1023.,1116.))/2048.).r;
  }

  vec3 base = stain * (1. + grainValue);
  base *= .43 + .62*diffuse + .42*backLight;
  base += vec3(.067,.019,.011) * (1. - facing);
  base += light*(.45+fresnel)*(.99 + flecks*.22) * (slip ? .78 : 1.);
  base += vec3(.13,.082,.055)*pow(max(n.y,0.),4.);
  vec3 gold = vec3(1.,.73,.32) * (.78 + diffuse*.25 + .17*flecks + .19*fibers)
              + light*.29 + vec3(.21,.17,.11)*pow(facing,7.);
  // Break up the edges of the gold leaf in the same light as the varnish.
  float bevel = clamp(dFdx(foil) + dFdy(foil),-1.,1.);
  result = vec4(mix(base,gold + .16*bevel,foil)*ao,1.);
}
`;
