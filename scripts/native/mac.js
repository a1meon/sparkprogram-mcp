// JXA + AppKit. No web view, command-line credentials or script result.
ObjC.import('Cocoa');
ObjC.bindFunction('isatty', ['int', ['int']]);

function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput;
  const output = $.NSFileHandle.fileHandleWithStandardOutput;
  function read() {
    const data = input.readDataOfLength(1);
    if (data.length === 0) return '';
    return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
  }
  function write(s) {
    output.writeData($(s + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
  }
  if ($.isatty(0) || $.isatty(1) || read() !== 'G') throw Error('Use scripts/login.mjs');

  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const menu = $.NSMenu.alloc.init;
  const edit = $.NSMenu.alloc.initWithTitle('编辑');
  const item = menu.addItemWithTitleActionKeyEquivalent('编辑', null, '');
  item.submenu = edit;
  for (const entry of [['剪切', 'cut:', 'x'], ['复制', 'copy:', 'c'], ['粘贴', 'paste:', 'v'], ['全选', 'selectAll:', 'a']]) {
    edit.addItemWithTitleActionKeyEquivalent(entry[0], entry[1], entry[2]);
  }
  app.mainMenu = menu;
  app.finishLaunching;
  const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, 440, 360), $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable,
    $.NSBackingStoreBuffered, false,
  );
  win.title = 'SparkProgram MCP';
  win.releasedWhenClosed = false;
  // A full-screen desktop client can be on a different Space from osascript.
  win.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces |
    $.NSWindowCollectionBehaviorFullScreenAuxiliary;
  win.level = $.NSFloatingWindowLevel;
  const view = win.contentView;
  function control(c, x, y, width, height) {
    c.frame = $.NSMakeRect(x, y, width, height);
    view.addSubview(c);
    return c;
  }
  function label(text, y, size, bold) {
    const c = control($.NSTextField.labelWithString(text), 28, y, 384, size + 7);
    c.font = bold ? $.NSFont.boldSystemFontOfSize(size) : $.NSFont.systemFontOfSize(size);
    c.textColor = bold ? $.NSColor.labelColor : $.NSColor.secondaryLabelColor;
    return c;
  }
  label('登录 SparkAI', 306, 22, true);
  label('非官方客户端  ·  仅连接 https://apis.sparkprogram.cn', 280, 13, false);
  label('账号', 234, 13, true);
  const account = control($.NSTextField.alloc.init, 28, 200, 384, 28);
  account.placeholderString = '输入 SparkAI 账号';
  label('密码', 164, 13, true);
  const password = control($.NSSecureTextField.alloc.init, 28, 130, 384, 28);
  password.placeholderString = '输入密码';
  account.nextKeyView = password;
  const status = label('本机只保存会话信息，不保存密码。', 90, 13, false);
  const cancel = control($.NSButton.alloc.init, 220, 26, 96, 36);
  const submit = control($.NSButton.alloc.init, 316, 26, 102, 36);
  cancel.bezelStyle = submit.bezelStyle = $.NSBezelStyleRounded;
  cancel.title = '取消';
  submit.title = '登录';
  cancel.keyEquivalent = '\u001b';
  submit.keyEquivalent = '\r';
  win.defaultButtonCell = submit.cell;
  const messages = {
    A: '登录未通过，请检查账号和密码后重试。',
    V: '无法验证账号权限，请检查空间权限后重试。',
    N: '无法连接 SparkAI 或响应异常，请稍后再试。',
    W: '无法保存会话，请检查本机目录权限。',
  };
  let done = false, busy = false, ready = false;
  function error(text) {
    status.textColor = $.NSColor.systemRedColor;
    status.stringValue = text;
  }
  function finish(success) {
    done = true;
    password.stringValue = '';
    win.close;
    if (!success) write('cancel');
  }
  function send() {
    if (busy || !ready) return;
    const user = ObjC.unwrap(account.stringValue).trim();
    const pass = ObjC.unwrap(password.stringValue);
    if (!user || !pass) {
      error('请填写账号和密码。');
      win.makeFirstResponder(user ? password : account);
      return;
    }
    busy = true;
    password.stringValue = '';
    account.enabled = password.enabled = submit.enabled = false;
    submit.title = '验证中…';
    status.textColor = $.NSColor.secondaryLabelColor;
    status.stringValue = '正在验证账号并保存本机会话…';
    write(JSON.stringify({ account: user, password: pass }));
  }
  function receive() {
    const result = read();
    if (result === 'S') return finish(true);
    if (!busy || !messages[result]) { done = true; win.close; return; }
    busy = false;
    account.enabled = password.enabled = submit.enabled = true;
    submit.title = '登录';
    error(messages[result]);
    win.makeFirstResponder(password);
    input.waitForDataInBackgroundAndNotify;
  }

  ObjC.registerSubclass({
    name: 'SparkProgramLoginActions',
    methods: {
      'submit:': {types: ['void', ['id']], implementation: send},
      'cancel:': {types: ['void', ['id']], implementation: function () { finish(false); }},
      'receive:': {types: ['void', ['id']], implementation: receive},
    },
  });
  const actions = $.SparkProgramLoginActions.alloc.init;
  submit.target = cancel.target = actions;
  submit.action = 'submit:';
  cancel.action = 'cancel:';
  // Return in the field editor does not always invoke the window's default button.
  password.target = actions;
  password.action = 'submit:';
  password.cell.sendsActionOnEndEditing = false;
  const center = $.NSNotificationCenter.defaultCenter;
  center.addObserverSelectorNameObject(actions, 'receive:', $.NSFileHandleDataAvailableNotification, input);
  input.waitForDataInBackgroundAndNotify;
  win.center;
  win.initialFirstResponder = account;
  win.makeKeyAndOrderFront(null);
  app.activateIgnoringOtherApps(true);
  win.orderFrontRegardless;
  win.makeFirstResponder(account);
  // A sandboxed process gets no window server. AppKit still calls the window
  // visible there, but it has no number and no screen, and nobody can see it.
  if (!(Number(win.windowNumber) > 0) || !(Number($.NSScreen.screens.count) > 0)) {
    write('hidden');
    return;
  }
  function onScreen() {
    return win.isVisible && win.isOnActiveSpace &&
      (win.occlusionState & $.NSWindowOcclusionStateVisible) !== 0;
  }
  const until = Date.now() + 2500;
  // Dispatch AppKit activation events. Running NSRunLoop alone can leave an
  // ordered window hidden, with no keyboard focus or occlusion-state update.
  while (!done && win.isVisible && !onScreen() && Date.now() < until) {
    const activation = app.nextEventMatchingMaskUntilDateInModeDequeue(
      Number.MAX_SAFE_INTEGER, $.NSDate.dateWithTimeIntervalSinceNow(0.05), $.NSDefaultRunLoopMode, true,
    );
    if (!activation.isNil()) app.sendEvent(activation);
    app.updateWindows;
  }
  if (done) return;
  if (!onScreen()) {
    write('hidden');
    win.close;
    return;
  }
  ready = true;
  write('ready');
  // JXA rounds AppKit's 64-bit NSEventMaskAny and drops the low bits for
  // keyboard and mouse events. All current event types fit in 53 exact bits.
  const eventMask = Number.MAX_SAFE_INTEGER;
  while (!done && win.isVisible) {
    const event = app.nextEventMatchingMaskUntilDateInModeDequeue(
      eventMask, $.NSDate.dateWithTimeIntervalSinceNow(0.1), $.NSDefaultRunLoopMode, true,
    );
    if (!event.isNil()) app.sendEvent(event);
    app.updateWindows;
  }
  center.removeObserver(actions);
  if (!done) write('cancel');
}
