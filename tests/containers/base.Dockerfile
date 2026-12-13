# A fresh machine for the plugin's container tests: Ubuntu with Node, git, gh, and tmux, which drives a
# harness's terminal interface, a user with an empty home, and no one's configuration.
FROM node:22-bookworm-slim AS node

FROM ubuntu:24.04
LABEL program-clerk.test=1
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git gh tmux \
  && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/ /usr/local/lib/node_modules/
# The user takes the host's uid, so git reads the checkout mounted from the host as its own.
ARG UID=1000
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
  && userdel --remove ubuntu \
  && useradd --create-home --shell /bin/bash --uid "$UID" tester
USER tester
WORKDIR /home/tester
ENV PATH=/home/tester/.local/bin:$PATH
