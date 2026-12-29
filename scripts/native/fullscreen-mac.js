// Native video only. The parent supplies a verified source via stdin.
ObjC.import('Cocoa');
ObjC.import('AVFoundation');
ObjC.import('AVKit');
ObjC.import('CoreMedia');

function run() {
  // The verified link can arrive after the window is already on screen.
  let input;
  ObjC.registerSubclass({
    name: 'SparkFilmSource',
    superclass: 'NSObject',
    methods: {
      'received:': {
        types: ['void', ['id']],
        implementation: function (note) {
          input = note.userInfo.objectForKey('NSFileHandleNotificationDataItem');
        },
      },
    },
  });
  const source = $.SparkFilmSource.alloc.init;
  const pipe = $.NSFileHandle.fileHandleWithStandardInput;
  $.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(
    source,
    'received:',
    'NSFileHandleReadToEndOfFileCompletionNotification',
    pipe,
  );
  pipe.readToEndOfFileInBackgroundAndNotify;
  const say = function (word) {
    $.NSFileHandle.fileHandleWithStandardOutput.writeData(
      $(word + '\n').dataUsingEncoding($.NSUTF8StringEncoding),
    );
  };
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  app.finishLaunching;
  const point = $.NSEvent.mouseLocation;
  let screen = $.NSScreen.mainScreen;
  const screens = $.NSScreen.screens;
  for (let i = 0; i < screens.count; i++) {
    const candidate = screens.objectAtIndex(i);
    if ($.NSPointInRect(point, candidate.frame)) screen = candidate;
  }
  ObjC.registerSubclass({
    name: 'SparkFilmWindow',
    superclass: 'NSWindow',
    methods: {
      canBecomeKeyWindow: {
        types: ['bool', []],
        implementation: function () {
          return true;
        },
      },
    },
  });
  const win = $.SparkFilmWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    screen.frame,
    $.NSWindowStyleMaskBorderless,
    $.NSBackingStoreBuffered,
    false,
  );
  win.releasedWhenClosed = false;
  win.backgroundColor = $.NSColor.blackColor;
  win.level = $.NSMainMenuWindowLevel + 1;
  win.collectionBehavior =
    $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorFullScreenAuxiliary;
  win.hasShadow = false;
  const view = $.AVPlayerView.alloc.initWithFrame(win.contentView.bounds);
  view.controlsStyle = $.AVPlayerViewControlsStyleNone;
  view.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable;
  win.contentView.addSubview(view);
  const frame = win.contentView.bounds;
  const wait = $.NSProgressIndicator.alloc.initWithFrame(
    $.NSMakeRect(frame.size.width / 2 - 16, frame.size.height / 2 - 4, 32, 32),
  );
  wait.style = 1;
  wait.appearance = $.NSAppearance.appearanceNamed('NSAppearanceNameDarkAqua');
  win.contentView.addSubview(wait);
  const text = $.NSTextField.labelWithString('正在加载视频 · Esc 取消');
  text.textColor = $.NSColor.colorWithWhiteAlpha(1, 0.6);
  text.font = $.NSFont.systemFontOfSize(13);
  text.alignment = 1;
  text.frame = $.NSMakeRect(0, frame.size.height / 2 - 42, frame.size.width, 20);
  win.contentView.addSubview(text);
  wait.startAnimation(null);
  let p, player;
  const seconds = function () {
    return $.CMTimeGetSeconds(player.currentTime);
  };
  const zero = $.CMTimeMake(0, 600);
  let ready = false,
    playing = true,
    done = false,
    end,
    deadline;
  const seek = function (pos) {
    const target = Math.max(p.start, Math.min(end - 0.02, pos));
    player.seekToTimeToleranceBeforeToleranceAfter($.CMTimeMakeWithSeconds(target, 600), zero, zero);
    if (playing) player.rate = p.rate;
  };
  const toggle = function () {
    playing = !playing;
    if (playing) player.rate = p.rate;
    else player.pause;
  };
  // Answer the click at once. The film fades in here as soon as it can play.
  app.presentationOptions =
    $.NSApplicationPresentationAutoHideDock | $.NSApplicationPresentationAutoHideMenuBar;
  win.setFrameDisplay(screen.frame, true);
  win.makeKeyAndOrderFront(null);
  app.activateIgnoringOtherApps(true);
  while (!done) {
    const event = app.nextEventMatchingMaskUntilDateInModeDequeue(
      Number.MAX_SAFE_INTEGER,
      $.NSDate.dateWithTimeIntervalSinceNow(0.016),
      $.NSDefaultRunLoopMode,
      true,
    );
    if (!event.isNil()) {
      if (Number(event.type) === Number($.NSEventTypeKeyDown)) {
        const code = Number(event.keyCode);
        if (code === 53 || (code === 12 && event.modifierFlags & $.NSEventModifierFlagCommand)) done = true;
        else if (!ready) continue;
        else if (code === 49 && !event.isARepeat) toggle();
        else if (code === 46) player.muted = !player.muted;
        else if (code === 123 || code === 124) seek(seconds() + (code === 123 ? -1 : 1));
        else app.sendEvent(event);
      } else if (Number(event.type) === Number($.NSEventTypeLeftMouseDown)) {
        if (event.clickCount > 1) done = true;
        else if (ready) toggle();
      } else app.sendEvent(event);
    }
    app.updateWindows;
    if (!player) {
      if (input === undefined) continue;
      const json = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding));
      if (!json) break;
      p = JSON.parse(json);
      end = p.end || Infinity;
      deadline = Date.now() + 18000;
      player = $.NSClassFromString('AVPlayer').playerWithURL($.NSURL.URLWithString(p.url));
      player.volume = p.volume;
      player.muted = p.muted;
      view.player = player;
    }
    if (Number(player.status) === 2 || Number(player.currentItem.status) === 2) break;
    if (!ready) {
      if (Date.now() > deadline) break;
      if (Number(player.currentItem.status) !== 1) continue;
      const duration = $.CMTimeGetSeconds(player.currentItem.duration);
      if (!isFinite(duration)) continue;
      end = Math.min(end, duration);
      if (end <= p.start) break;
      seek(p.position >= end ? p.start : p.position);
      wait.stopAnimation(null);
      wait.removeFromSuperview;
      text.removeFromSuperview;
      ready = true;
      say('ready');
    } else {
      if (!win.isVisible) break;
      if (playing && seconds() >= end - 0.012) seek(p.start);
    }
  }
  // Leaving early is a choice, not a playback failure.
  if (done && !ready) say('closed');
  if (player) player.pause;
  win.close;
}
