# Known limitations

- MCF 1.2-rc.1 is a candidate; its support here follows the candidate, not a
  released standard. See [figures](figures.md) for the limits of the runtime.
- The figure runtime was tested in Chromium only, and with no screen reader.

- Static output cannot deliver files to an instructor or finalize manual grades.
- Remote content is not fetched; YouTube playback requires network access and
  may require HTTP rather than `file://`.
- Archive parse APIs retain temporary extracted roots until process exit because
  returned normalized models may still need asset bytes.
- Source locations are not yet precise for every nested schema field.
- No complete MCF writer exists; writer conformance is not claimed.
- Browser acceptance presently concentrates on the adversarial feature package;
  the full nine-type reload matrix should continue expanding.
