# RNL Viewer

Upstream rich-netlist/rnl @ 7647c57847d40245cd0aac49605ea72c1567ab28. UI 0.6.6, core @rich-netlist/runtime 0.6.7.
Copyright 2026 many-question. Code MIT; standard packages CC0-1.0; Noto font metrics copyright 2014-2021 Adobe under OFL-1.1.
Local changes: additive ic-selection-bridge.js, ic-context-metadata.js and index script tag; inline startup scripts externalized for strict CSP; system-font fallback; no external package catalog; build metadata; ChipDock Studio URL redirect, renderer-relative catalog URLs and detached-window routing.
This interface is the upstream RNL Viewer, not a recreation. Selection adapter is project-specific and not an upstream API guarantee.

CircuitGit displays the selected instance’s literal model and dimensions from its exact Document source span in the existing status bar; the shared read-only inspector lives in `modules/schematic/instance-properties.js`. This local adaptation does not change the drawing, netlist or parameter expressions.
