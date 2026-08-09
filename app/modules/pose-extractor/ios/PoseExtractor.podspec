Pod::Spec.new do |s|
  s.name           = 'PoseExtractor'
  s.version        = '1.0.0'
  s.summary        = 'On-device MediaPipe pose extraction (official MediaPipeTasksVision SDK) - the production counterpart to docs/ondevice-parity/'
  s.description    = 'Wraps the official Google MediaPipeTasksVision SDK for on-device pose extraction, shared unchanged (via project.yml sources, not a copy) with mac-reference-harness/ so reference clips (Mac, Simulator) and user attempts (iPhone) run the identical extraction code - see docs/decisions/0015-on-device-ios-extraction.md.'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '15.0'
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'MediaPipeTasksVision'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
  # pose_landmarker_full.task, staged into Resources/ before building - see
  # Resources/README.md. A native pod resource rather than a JS/expo-asset
  # bundle since it's static and known at build time; only per-attempt
  # VIDEO paths (dynamic, created at runtime) go through JS.
  s.resource = 'ios/Resources/*.task'
end
