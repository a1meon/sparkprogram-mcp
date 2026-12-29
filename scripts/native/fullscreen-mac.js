// Native video only. The parent supplies a verified source via stdin.
ObjC.import('Cocoa');
ObjC.import('AVFoundation');
ObjC.import('AVKit');
ObjC.import('CoreMedia');

function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const p = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)));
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
  const player = $.NSClassFromString('AVPlayer').playerWithURL($.NSURL.URLWithString(p.url));
  player.volume = p.volume;
  player.muted = p.muted;
  view.player = player;
  const seconds = function () {
    return $.CMTimeGetSeconds(player.currentTime);
  };
  const zero = $.CMTimeMake(0, 600);
  let ready = false,
    playing = true,
    done = false,
    end = p.end || Infinity;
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
  const deadline = Date.now() + 18000;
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
        else if (code === 49 && !event.isARepeat) toggle();
        else if (code === 46) player.muted = !player.muted;
        else if (code === 123 || code === 124) seek(seconds() + (code === 123 ? -1 : 1));
        else app.sendEvent(event);
      } else if (Number(event.type) === Number($.NSEventTypeLeftMouseDown)) {
        if (event.clickCount > 1) done = true;
        else toggle();
      } else app.sendEvent(event);
    }
    app.updateWindows;
    if (Number(player.status) === 2 || Number(player.currentItem.status) === 2) break;
    if (!ready) {
      if (Date.now() > deadline) break;
      if (Number(player.currentItem.status) !== 1) continue;
      const duration = $.CMTimeGetSeconds(player.currentItem.duration);
      if (!isFinite(duration)) continue;
      end = Math.min(end, duration);
      if (end <= p.start) break;
      seek(p.position >= end ? p.start : p.position);
      app.presentationOptions =
        $.NSApplicationPresentationAutoHideDock | $.NSApplicationPresentationAutoHideMenuBar;
      win.setFrameDisplay(screen.frame, true);
      win.makeKeyAndOrderFront(null);
      app.activateIgnoringOtherApps(true);
      ready = true;
      $.NSFileHandle.fileHandleWithStandardOutput.writeData(
        $('ready\n').dataUsingEncoding($.NSUTF8StringEncoding),
      );
    } else {
      if (!win.isVisible) break;
      if (playing && seconds() >= end - 0.012) seek(p.start);
    }
  }
  player.pause;
  win.close;
}
