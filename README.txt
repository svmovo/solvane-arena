SOLVANE ARENA - stadium ticketing site
======================================

A self-contained static site. No build step, no dependencies, no network calls.
Open index.html in any modern browser (double-click it) and it runs.

FILES
  index.html              the page
  assets/css/style.css    all styling (desktop + phone)
  assets/js/engine.js     small 3D engine: camera, projection, painter sort, bloom
  assets/js/scene.js      the stadium: pitch, tiers, seats, roof, floodlights
  assets/js/app.js        seat picking, camera moves, ticket panel, checkout demo

WHAT IS REAL
  - The stadium is genuine 3D geometry (an ellipse of two seating tiers, a roof,
    a lit facade, floodlight masts) projected to the canvas by hand, sorted
    back-to-front every frame. Nothing is a video or a stock image.
  - The seat view is rendered by the same engine with the camera placed at the
    eye point of the seat you picked: row, seat and section all move it. The
    distance and height readouts under it are computed from that position.
  - 24 sections (101-112 lower, 201-212 upper), 14 rows, 26 seats a row.
    Availability is generated deterministically from a hash, so it is stable
    between reloads. Prices come from tier, row and how central the block is.
  - Buying is a demo checkout: it holds the seat for 10 minutes on screen and
    issues nothing. No payment, no server, no data leaves the page.

CONTROLS
  Click a section chip to fly the camera around the bowl.
  Click a seat on the stand, or a seat number in the row strip.
  Arrow keys move row/seat, Escape closes the checkout.
  "Expand" opens the full-screen view from the chosen seat.

Tested in Chrome at 1440x900 and 390x844 (device pixel ratio 2 and 3).

WHAT CHANGED IN THIS BUILD (visual + motion upgrade)
  - The bowl is a smooth superelliptical (rounded-rectangle) bowl with 60
    facets per ring instead of 12, so silhouettes read as curves, not corners.
  - Real shading: four floodlight banks plus sky ambient and a turf bounce,
    with distance haze. Every surface is lit, nothing is a flat fill.
  - Dense seat rows on both tiers, crisp step shadows, lit roof soffit and rim,
    ribbed facade with lit bays, LED board ring, volumetric light cones.
  - Turf: 20 mowing stripes, light pools, grain, proper markings.
  - The seat view renders the stands around you instead of a flat backdrop.
  - Camera moves glide: the section camera interpolates in polar space with
    frame-rate independent damping, so it arcs around the bowl instead of
    jumping. The hero orbit runs off the frame clock, not a fixed tick.

WHAT DID NOT CHANGE
  - Seat picking, the seat map, availability, pricing, the buy panel, the
    checkout demo, the row strip and the view from the chosen seat all work
    exactly as before. Same sections, same rows, same seats, same prices.

PERFORMANCE
  The whole scene is drawn as a fixed painter-ordered stack of layers and
  every layer batches its facets by colour, so a frame costs a few dozen
  fills rather than a few thousand. The frame buffer is capped at ~2.4M
  device pixels (device pixel ratio capped at 1.5), the bloom is a single
  downsample-and-add with no canvas filter, light halos come from cached
  sprites, and the seat map only redraws while the camera is actually
  moving. If a device still cannot hold the frame, the render target
  shrinks first, then detail steps down.
  Add ?q=low / ?q=med / ?q=high / ?q=ultra to the URL to pin the preset
  (?q=high is the default on a normal machine).

MOTION (v3)
  - A section change is a timed, eased camera move: ease-in-out, 0.8s between
    neighbouring blocks up to 1.35s across the bowl, with a slight pull-back
    and field-of-view breathe through the middle, then a settle. It always
    finishes in the same time for the same distance, so it never creeps.
  - The move is drawn into a 70% render target and snapped back to full
    resolution the moment it settles, so the transition keeps its frame rate
    and the still frame stays sharp.
  - While the page is scrolling the hero renders every other frame, which
    leaves the frame budget to the scroll.
  - Anchor links scroll smoothly (honouring prefers-reduced-motion).
