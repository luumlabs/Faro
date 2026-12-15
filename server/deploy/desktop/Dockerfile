FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS packages
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      dbus-daemon fonts-dejavu-core mousepad openbox pcmanfm python3-pil python3-xlib \
      tigervnc-standalone-server tint2 x11-utils x11-xserver-utils xauth xclip xdotool xterm \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 --shell /bin/bash desktop \
    && install -d -o desktop -g desktop -m 0700 /run/faro-desktop /home/desktop/Documents

FROM packages
ARG FARO_DESKTOP_UID=1000
ARG FARO_DESKTOP_GID=1000
RUN test "$FARO_DESKTOP_UID" -gt 0 && test "$FARO_DESKTOP_GID" -gt 0 \
    && groupmod -g "$FARO_DESKTOP_GID" desktop && usermod -u "$FARO_DESKTOP_UID" -g desktop desktop \
    && chown -R desktop:desktop /home/desktop /run/faro-desktop \
    && install -d -m 0755 /usr/local/lib/faro
COPY --chmod=0644 session.sh /usr/local/lib/faro/session.sh
COPY --chmod=0644 bridge.py desktop_session.py /usr/local/lib/faro/
ENV HOME=/home/desktop DISPLAY=:1 XDG_RUNTIME_DIR=/tmp/faro-runtime LANG=C.UTF-8
USER desktop
# Check the installed paths as the unprivileged session user. Some builders apply
# COPY --chmod to newly created parent directories as well as the files.
RUN cd /usr/local/lib/faro && test -r session.sh && test -r bridge.py && test -r desktop_session.py
HEALTHCHECK --interval=10s --timeout=4s --start-period=15s CMD ["python3","/usr/local/lib/faro/bridge.py","health"]
ENTRYPOINT ["bash","/usr/local/lib/faro/session.sh"]
