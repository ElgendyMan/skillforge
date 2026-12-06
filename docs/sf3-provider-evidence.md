# SF-SH3 provider evidence sources

The official ClamAV Docker documentation says the official image exposes clamd on TCP 3310 inside the container network, supports container health checks that ping clamd, and warns that TCP has no transport encryption and should not be exposed publicly. It also documents that the image starts freshclam and clamd and that signature loading can require substantial memory.

Source: https://docs.clamav.net/manual/Installing/Docker.html

The official Docker Hub page for `clamav/clamav:1.4.3` reports image/index digest `sha256:75fb5fd95fcbe1d7e6d240c369c1572b686ee2c95949d1042b5148de8eddebb4`.

Source: https://hub.docker.com/layers/clamav/clamav/1.4.3/images/sha256-016f4ce1b3dab64232e0d740c4244f94703fb7e1c8e4ed8cf5a67ad05eaaecc1

This is deployment documentation and an image pin, not evidence that the current Sandbox ran ClamAV. Docker is unavailable in this environment; the protected CI/integration workflow must execute the compose service before real-provider acceptance is claimed.
