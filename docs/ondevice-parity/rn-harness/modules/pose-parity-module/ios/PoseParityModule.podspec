Pod::Spec.new do |s|
  s.name           = 'PoseParityModule'
  s.version        = '1.0.0'
  s.summary        = 'A sample project summary'
  s.description    = 'A sample project description'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '15.0',
    :tvos => '15.0'
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # The same official pod the pure-Swift harness (docs/ondevice-parity/swift-harness/)
  # uses - this experiment tests whether the RN/Expo bridge layer itself adds any
  # divergence on TOP of that harness's already-measured numbers, not a different
  # MediaPipe integration.
  s.dependency 'MediaPipeTasksVision'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
