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
