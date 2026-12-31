# The base machine with the latest VS Code and a virtual display for its window.
FROM pc-test-base
LABEL program-clerk.test=1
USER root
RUN arch=$(dpkg --print-architecture | sed s/amd64/x64/) \
  && curl -fsSL --speed-limit 1000 --speed-time 20 --retry 5 --retry-all-errors -o /tmp/code.deb "https://code.visualstudio.com/sha/download?build=stable&os=linux-deb-$arch" \
  && apt-get update \
  && apt-get install -y --no-install-recommends /tmp/code.deb libasound2t64 dbus xvfb \
  && rm -rf /var/lib/apt/lists/* /tmp/code.deb
USER tester
ENV SHELL=/bin/bash
