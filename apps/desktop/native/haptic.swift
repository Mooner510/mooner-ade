// Trackpad haptics for the desktop app (macOS only). Electron has no haptic API, so main.js keeps this tiny process running
// and writes one pattern name per line to its stdin (src/haptic.js). It exits when stdin closes, which is when the app goes away.
// The public API has no strength setting; the three patterns are the only dial.
import AppKit

let patterns: [String: NSHapticFeedbackManager.FeedbackPattern] = [
  "alignment": .alignment,
  "levelChange": .levelChange,
  "generic": .generic,
]

while let line = readLine() {
  if let pattern = patterns[line] { NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now) }
}
