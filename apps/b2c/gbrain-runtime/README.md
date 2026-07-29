# gbrain-runtime — built, never committed

Run `../scripts/build-gbrain-bundle.sh` to fill this directory with the bun
runtime + pinned gbrain source + schema pack that ship as electron-builder
extraResources. Empty (just this file) is a valid state: the app packages
without a brain runtime and `brainProvisioner.cjs` resolves to null — brain
off, app fully functional.
