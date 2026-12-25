export CI=1; npm run fixtures 2>&1 | tail -1
only() { sed -E 's/\x1b\[[0-9;]*m//g' | grep -E "^ *(✓|×|❯) |FAIL|^(Assertion)?Error:|Tests |Test Files|Unhandled|Duration" | cut -c1-230; }
echo "=== app in Chromium"; npx vp test run --project unit --project browser tests/app 2>&1 | only; one=${PIPESTATUS[0]}
echo "=== components in Firefox"; npx vp test run --project firefox --project phone --project autoplay tests/app 2>&1 | only; two=${PIPESTATUS[0]}
sudo apt-get install -y -qq pulseaudio pulseaudio-utils > /tmp/apt.log 2>&1 || tail -3 /tmp/apt.log
pulseaudio --start --exit-idle-time=-1; pactl load-module module-null-sink; pactl info | grep -i "default sink"
echo "=== app in Firefox, with a sound output"; MEDIA_PLAYER_APP_ENGINE=firefox npx vp test run --project unit tests/app 2>&1 | only; three=${PIPESTATUS[0]}
echo "exit codes: Chromium $one, components in Firefox $two, app in Firefox $three"
exit $((one + two))
