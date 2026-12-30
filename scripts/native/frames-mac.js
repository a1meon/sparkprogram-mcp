// Reads single frames of a remote film and returns one labelled sheet. The
// parent supplies a verified source via stdin. Nothing is written to disk.
ObjC.import('AppKit');
ObjC.import('AVFoundation');
ObjC.import('CoreMedia');

function run() {
  const say = function (value) {
    $.NSFileHandle.fileHandleWithStandardOutput.writeData(
      $(JSON.stringify(value) + '\n').dataUsingEncoding($.NSUTF8StringEncoding),
    );
  };
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const p = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)));
  const asset = $.NSClassFromString('AVURLAsset').URLAssetWithURLOptions($.NSURL.URLWithString(p.url), $());
  const duration = $.CMTimeGetSeconds(asset.duration);
  if (!isFinite(duration) || duration <= 0) return say({ error: 'open' });
  const from = Math.min(p.start || 0, duration),
    to = Math.min(p.end || duration, duration);
  if (to - from < 0.01) return say({ error: 'range', duration: duration });
  const maker = $.NSClassFromString('AVAssetImageGenerator').assetImageGeneratorWithAsset(asset);
  maker.appliesPreferredTrackTransform = true;
  const near = $.CMTimeMakeWithSeconds(0.04, 600);
  maker.requestedTimeToleranceBefore = near;
  maker.requestedTimeToleranceAfter = near;
  const shots = p.shots || [];
  const points = [];
  if (p.per)
    shots.forEach(function (s, k) {
      const e = k + 1 < shots.length ? shots[k + 1] : duration;
      for (let i = 0; i < p.per && s < duration; i++) points.push(s + ((e - s) * (i + 0.5)) / p.per);
    });
  else for (let i = 0; i < p.count; i++) points.push(from + ((to - from) * (i + 0.5)) / p.count);
  const frames = [];
  for (const at of points) {
    const image = maker.copyCGImageAtTimeActualTimeError($.CMTimeMakeWithSeconds(at, 600), null, null);
    const picture = image && $.NSBitmapImageRep.alloc.initWithCGImage(image);
    if (picture && Number(picture.pixelsWide) > 0) frames.push({ at: at, picture: picture });
  }
  if (!frames.length) return say({ error: 'frames' });
  const w = Number(frames[0].picture.pixelsWide),
    h = Number(frames[0].picture.pixelsHigh),
    n = frames.length;
  let cols = 1,
    scale = 0;
  for (let c = 1; c <= n; c++) {
    const s = Math.min(1, p.side / (c * w), p.side / (Math.ceil(n / c) * h));
    if (s > scale + 1e-6) {
      scale = s;
      cols = c;
    }
  }
  const cw = Math.floor(w * scale),
    ch = Math.floor(h * scale),
    rows = Math.ceil(n / cols);
  const sheet = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, cw * cols, ch * rows, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0,
  );
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(sheet));
  $.NSColor.blackColor.set;
  $.NSRectFill($.NSMakeRect(0, 0, cw * cols, ch * rows));
  const size = Math.max(13, Math.round(Math.min(cw, ch) / 16));
  const style = $.NSMutableDictionary.alloc.init;
  style.setObjectForKey($.NSFont.boldSystemFontOfSize(size), $.NSFontAttributeName);
  style.setObjectForKey($.NSColor.whiteColor, $.NSForegroundColorAttributeName);
  style.setObjectForKey($.NSColor.colorWithWhiteAlpha(0, 0.7), $.NSBackgroundColorAttributeName);
  frames.forEach(function (f, i) {
    const x = (i % cols) * cw,
      y = (rows - 1 - Math.floor(i / cols)) * ch;
    // A still for a new video has no frame and no label.
    if (p.plain) return f.picture.drawInRect($.NSMakeRect(x, y, cw, ch));
    f.picture.drawInRect($.NSMakeRect(x + 1, y + 1, cw - 2, ch - 2));
    let shot = 0;
    shots.forEach(function (s, k) {
      if (f.at >= s) shot = k + 1;
    });
    const text = ' ' + f.at.toFixed(1) + 's' + (shot ? ' #' + shot : '') + ' ';
    $(text).drawAtPointWithAttributes($.NSMakePoint(x + 5, y + ch - size * 1.35 - 5), style);
  });
  $.NSGraphicsContext.restoreGraphicsState;
  // Every cell has a black edge. A light corner means that nothing was drawn.
  const corner = sheet.colorAtXY(0, 0);
  if (corner.isNil() || Number(corner.alphaComponent) < 0.9) return say({ error: 'draw' });
  const options = $.NSDictionary.dictionaryWithObjectForKey($(p.plain ? 0.94 : 0.8), $.NSImageCompressionFactor);
  const jpeg = sheet.representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, options);
  say({
    duration: duration,
    times: frames.map(function (f) {
      return Number(f.at.toFixed(2));
    }),
    columns: cols,
    jpeg: ObjC.unwrap(jpeg.base64EncodedStringWithOptions(0)),
  });
}
