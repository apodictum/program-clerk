# The base machine with the latest GitHub Copilot app, a virtual display for its window, and a keyring, where
# the app keeps its sign-in.
FROM pc-test-base
LABEL program-clerk.test=1
USER root
# The app's package doesn't name libasound2t64, and the app doesn't start without it.
RUN arch=$(dpkg --print-architecture | sed s/amd64/x64/) \
  && curl -fsSL --speed-limit 1000 --speed-time 20 --retry 5 --retry-all-errors -o /tmp/app.deb "https://github.com/github/app/releases/latest/download/GitHub-Copilot-linux-$arch.deb" \
  && apt-get update \
  && apt-get install -y --no-install-recommends /tmp/app.deb libasound2t64 dbus gnome-keyring xvfb \
  && rm -rf /var/lib/apt/lists/* /tmp/app.deb
USER tester
# The sign-in volume mounts here; a new volume takes this folder's owner.
RUN mkdir -p /home/tester/signed-in
ENV SHELL=/bin/bash
