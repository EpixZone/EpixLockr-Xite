"use strict";

// Legacy starter and the native vector in epix-crypt/src/xite_address.rs.
const legacy = "epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs";
const hybrid = "epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n";
// The test node listens only on IPv4 loopback. The isolated origin has
// the same port and address label as a real local EpixNet content frame.
function contentURL(server) {
  const address = server.address();
  if (address.address !== "127.0.0.1") throw new Error("Expected a loopback-only test server.");
  const url = new URL("http://127.0.0.1");
  url.hostname = hybrid + ".localhost";
  url.port = String(address.port);
  return url;
}

module.exports = { legacy, hybrid, contentURL };
