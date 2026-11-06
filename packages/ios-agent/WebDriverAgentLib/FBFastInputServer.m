#import "FBFastInputServer.h"

#import <UIKit/UIKit.h>
#import <XCTest/XCTest.h>
#import <XCTest/XCUIDevice.h>
#import <sys/socket.h>
#import <netinet/in.h>
#import <netinet/tcp.h>
#import <arpa/inet.h>
#import <unistd.h>
#import <dlfcn.h>

/**
 * Private XCTest event API — the same symbols WebDriverAgent uses
 * (see its PrivateHeaders/XCTest). Declared locally so this file is
 * self-contained and drops into the WDA target without depending on header paths.
 * Signatures confirmed against appium/WebDriverAgent; may need minor tweaks
 * when the Xcode version changes (README: "When it won't link").
 */
@interface XCPointerEventPath : NSObject
- (instancetype)initForTouchAtPoint:(CGPoint)point offset:(double)offset;
- (void)moveToPoint:(CGPoint)point atOffset:(double)offset;
- (void)liftUpAtOffset:(double)offset;
- (void)pressDownAtOffset:(double)offset;
@end

@interface XCSynthesizedEventRecord : NSObject
- (instancetype)initWithName:(NSString *)name interfaceOrientation:(long long)orientation;
- (void)addPointerEventPath:(XCPointerEventPath *)path;
@property (nonatomic) BOOL beginsPersistentState;
@property (nonatomic) BOOL endsPersistentState;
@end

@protocol XCTMobileEventSynthesizing <NSObject>
- (void)synthesizeEvent:(XCSynthesizedEventRecord *)record
             completion:(void (^)(BOOL success, NSError *_Nullable error))completion;
@end

@interface XCUIDevice (FBEventSynthesizer)
- (id<XCTMobileEventSynthesizing>)eventSynthesizer;
@end

#pragma mark - Protocol types

typedef NS_ENUM(uint8_t, FBFastInputType) {
  FBFastInputTap = 0x01,
  FBFastInputDown = 0x02,
  FBFastInputMove = 0x03,
  FBFastInputUp = 0x04,
  FBFastInputSwipe = 0x05,
  FBFastInputPress = 0x06,
  FBFastInputText = 0x10,
  FBFastInputButton = 0x20,
  FBFastInputInfo = 0x30,
};

#pragma mark - Big-endian number reads

static float FBReadFloatBE(const uint8_t *b)
{
  uint32_t u = ((uint32_t)b[0] << 24) | ((uint32_t)b[1] << 16) | ((uint32_t)b[2] << 8) | (uint32_t)b[3];
  float f;
  memcpy(&f, &u, sizeof(f));
  return f;
}

static uint16_t FBReadU16BE(const uint8_t *b)
{
  return (uint16_t)((b[0] << 8) | b[1]);
}

#pragma mark - Server

@implementation FBFastInputServer {
  int _listenFd;
  int _clientFd;
  BOOL _running;
  dispatch_queue_t _syntQueue;  // serializes event synthesis
  NSTimer *_keepAwakeTimer;     // keeps the screen awake while WDA lives (see keep-awake)
}

+ (FBFastInputServer *)sharedServer
{
  static FBFastInputServer *instance;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    instance = [FBFastInputServer new];
  });
  return instance;
}

- (instancetype)init
{
  if ((self = [super init])) {
    _listenFd = -1;
    _clientFd = -1;
    _syntQueue = dispatch_queue_create("mdf.fastinput.synthesis", DISPATCH_QUEUE_SERIAL);
  }
  return self;
}

- (BOOL)isRunning
{
  return _running;
}

- (BOOL)startOnPort:(uint16_t)port error:(NSError **)error
{
  if (_running) {
    return YES;
  }

  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) {
    return [self failWith:error message:@"socket() failed"];
  }

  int yes = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_ANY);  // go-ios forward connects to the port on the phone
  addr.sin_port = htons(port);

  if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
    close(fd);
    return [self failWith:error message:[NSString stringWithFormat:@"bind(%u) failed", port]];
  }
  if (listen(fd, 1) < 0) {
    close(fd);
    return [self failWith:error message:@"listen() failed"];
  }

  _listenFd = fd;
  _running = YES;

  // accept/recv loop on a separate thread — blocking, doesn't touch the main runloop.
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
    [self acceptLoop];
  });

  NSLog(@"[FastInput] listening on port %u", port);
  [self startKeepAwake];
  return YES;
}

/**
 * Keeps the screen awake as long as WDA lives — the phone never sleeps the
 * screen, so Auto-Lock can't suspend the XCTest runner. This stops WDA from
 * flapping on phones without a manual Auto-Lock=Never (see farm notes).
 *
 * Two mechanisms, for safety across iOS versions:
 *   1) UIApplication.idleTimerDisabled = YES — works while the runner is active;
 *   2) a periodic GSEventResetIdleTimer() — resets the SYSTEM idle timer just
 *      like a screen touch, even in the background. Loaded via dlsym (private
 *      framework), so a missing symbol doesn't break the build — we degrade to (1).
 * Fired every 25 s; a typical Auto-Lock is >=30 s, so the timer never expires.
 */
- (void)startKeepAwake
{
  dispatch_async(dispatch_get_main_queue(), ^{
    static void (*gsResetIdle)(void) = NULL;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      void *h = dlopen("/System/Library/PrivateFrameworks/GraphicsServices.framework/GraphicsServices", RTLD_LAZY);
      if (h != NULL) { gsResetIdle = (void (*)(void))dlsym(h, "GSEventResetIdleTimer"); }
      NSLog(@"[FastInput] keep-awake: GSEventResetIdleTimer %@", gsResetIdle ? @"available" : @"MISSING (idleTimerDisabled only)");
    });
    void (^push)(void) = ^{
      @try { UIApplication.sharedApplication.idleTimerDisabled = YES; } @catch (__unused NSException *e) {}
      if (gsResetIdle != NULL) { gsResetIdle(); }
    };
    push();
    [self->_keepAwakeTimer invalidate];
    self->_keepAwakeTimer = [NSTimer scheduledTimerWithTimeInterval:25.0 repeats:YES block:^(__unused NSTimer *t) {
      push();
    }];
  });
}

- (void)stop
{
  _running = NO;
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_keepAwakeTimer invalidate]; self->_keepAwakeTimer = nil; });
  if (_clientFd >= 0) { close(_clientFd); _clientFd = -1; }
  if (_listenFd >= 0) { close(_listenFd); _listenFd = -1; }
}

- (BOOL)failWith:(NSError **)error message:(NSString *)message
{
  if (error) {
    *error = [NSError errorWithDomain:@"mdf.fastinput" code:1
                             userInfo:@{NSLocalizedDescriptionKey: message}];
  }
  NSLog(@"[FastInput] %@", message);
  return NO;
}

#pragma mark - Connection loop

- (void)acceptLoop
{
  while (_running && _listenFd >= 0) {
    int client = accept(_listenFd, NULL, NULL);
    if (client < 0) {
      if (_running) { NSLog(@"[FastInput] accept() failed"); }
      break;
    }

    // No Nagle's algorithm — the hot path must go out immediately, not wait on a buffer.
    int yes = 1;
    setsockopt(client, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof(yes));

    // One connection per device: a new one replaces the old.
    if (_clientFd >= 0) { close(_clientFd); }
    _clientFd = client;
    NSLog(@"[FastInput] provider connected");

    [self readLoopForClient:client];

    if (_clientFd == client) { _clientFd = -1; }
    close(client);
    NSLog(@"[FastInput] provider disconnected");
  }
}

/** Reads exactly `count` bytes, or returns NO on close/error. */
static BOOL FBReadFully(int fd, uint8_t *buf, size_t count)
{
  size_t got = 0;
  while (got < count) {
    ssize_t n = recv(fd, buf + got, count - got, 0);
    if (n <= 0) { return NO; }
    got += (size_t)n;
  }
  return YES;
}

- (void)readLoopForClient:(int)fd
{
  uint8_t header[3];
  uint8_t payload[1024];

  while (_running) {
    // Frame header: [type:u8][len:u16 BE]
    if (!FBReadFully(fd, header, sizeof(header))) { break; }
    FBFastInputType type = (FBFastInputType)header[0];
    uint16_t len = FBReadU16BE(header + 1);
    if (len > sizeof(payload)) {
      NSLog(@"[FastInput] frame too large (%u B) — closing", len);
      break;
    }
    if (len > 0 && !FBReadFully(fd, payload, len)) { break; }

    [self handleType:type payload:payload length:len clientFd:fd];
  }
}

#pragma mark - Command handling

- (void)handleType:(FBFastInputType)type payload:(const uint8_t *)p length:(uint16_t)len clientFd:(int)fd
{
  switch (type) {
    case FBFastInputTap: {
      if (len < 8) { return; }
      CGPoint pt = CGPointMake(FBReadFloatBE(p), FBReadFloatBE(p + 4));
      [self tapAt:pt ackFd:fd];
      break;
    }
    case FBFastInputSwipe: {
      if (len < 20) { return; }
      CGPoint a = CGPointMake(FBReadFloatBE(p), FBReadFloatBE(p + 4));
      CGPoint b = CGPointMake(FBReadFloatBE(p + 8), FBReadFloatBE(p + 12));
      double durMs = FBReadFloatBE(p + 16);
      [self swipeFrom:a to:b duration:durMs / 1000.0 ackFd:fd];
      break;
    }
    case FBFastInputPress: {
      if (len < 12) { return; }
      CGPoint pt = CGPointMake(FBReadFloatBE(p), FBReadFloatBE(p + 4));
      double durMs = FBReadFloatBE(p + 8);
      [self pressAt:pt duration:durMs / 1000.0 ackFd:fd];
      break;
    }
    case FBFastInputText: {
      if (len < 2) { return; }
      uint16_t tlen = FBReadU16BE(p);
      if (tlen + 2 > len) { return; }
      NSString *text = [[NSString alloc] initWithBytes:p + 2 length:tlen encoding:NSUTF8StringEncoding];
      [self typeText:text];
      break;
    }
    case FBFastInputButton: {
      if (len < 1) { return; }
      [self pressButton:p[0]];
      break;
    }
    case FBFastInputInfo: {
      [self replyInfoToClient:fd];
      break;
    }
    // DOWN/MOVE/UP (0x02-0x04) — experimental live mode, see PROTOCOL.md.
    // Skipped for now: in the reliable mode the host sends SWIPE.
    default:
      break;
  }
}

#pragma mark - Event synthesis (same API as WDA)

- (long long)interfaceOrientation
{
  // v0: portrait. We'll pass orientation from the host once INFO is wired both ways.
  return (long long)UIInterfaceOrientationPortrait;
}

- (void)dispatchRecord:(XCSynthesizedEventRecord *)record ackFd:(int)fd
{
  id<XCTMobileEventSynthesizing> synth = [[XCUIDevice sharedDevice] eventSynthesizer];
  // Don't block the synthesis thread waiting on the runloop — after the event
  // runs we send back a 1-byte ACK (0x06). The provider may ignore it
  // (fire-and-forget) or use it for timing/pacing. It gates execution, not quiescence.
  [synth synthesizeEvent:record completion:^(BOOL ok, NSError *err) {
    if (!ok) { NSLog(@"[FastInput] synthesizeEvent error: %@", err); }
    if (fd >= 0) { uint8_t ack = 0x06; send(fd, &ack, 1, 0); }
  }];
}

- (void)tapAt:(CGPoint)pt ackFd:(int)fd
{
  dispatch_async(_syntQueue, ^{
    XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTouchAtPoint:pt offset:0.0];
    [path liftUpAtOffset:0.05];
    XCSynthesizedEventRecord *record =
        [[XCSynthesizedEventRecord alloc] initWithName:@"fastTap"
                                  interfaceOrientation:[self interfaceOrientation]];
    [record addPointerEventPath:path];
    [self dispatchRecord:record ackFd:fd];
  });
}

- (void)swipeFrom:(CGPoint)a to:(CGPoint)b duration:(double)seconds ackFd:(int)fd
{
  double dur = MAX(seconds, 0.01);
  dispatch_async(_syntQueue, ^{
    XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTouchAtPoint:a offset:0.0];
    [path moveToPoint:b atOffset:dur];
    [path liftUpAtOffset:dur];
    XCSynthesizedEventRecord *record =
        [[XCSynthesizedEventRecord alloc] initWithName:@"fastSwipe"
                                  interfaceOrientation:[self interfaceOrientation]];
    [record addPointerEventPath:path];
    [self dispatchRecord:record ackFd:fd];
  });
}

- (void)pressAt:(CGPoint)pt duration:(double)seconds ackFd:(int)fd
{
  double dur = MAX(seconds, 0.05);
  dispatch_async(_syntQueue, ^{
    XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTouchAtPoint:pt offset:0.0];
    [path liftUpAtOffset:dur];
    XCSynthesizedEventRecord *record =
        [[XCSynthesizedEventRecord alloc] initWithName:@"fastPress"
                                  interfaceOrientation:[self interfaceOrientation]];
    [record addPointerEventPath:path];
    [self dispatchRecord:record ackFd:fd];
  });
}

- (void)typeText:(NSString *)text
{
  if (text.length == 0) { return; }
  // Text goes to the app holding keyboard focus. We use public XCUITest —
  // this is a cold, rare path where latency doesn't matter.
  dispatch_async(_syntQueue, ^{
    @try {
      [[NSClassFromString(@"XCUIApplication") new] typeText:text];
    } @catch (NSException *e) {
      NSLog(@"[FastInput] typeText exception: %@", e);
    }
  });
}

- (void)pressButton:(uint8_t)button
{
  dispatch_async(_syntQueue, ^{
    if (button == 0) {
      // Home — public XCUIDevice.
      [[XCUIDevice sharedDevice] pressButton:XCUIDeviceButtonHome];
    }
    // Volume/Lock — no public API; we'll add it privately in a later step.
  });
}

/**
 * Real screen size in POINTS.
 *
 * `[UIScreen mainScreen].bounds` in the runner process returns the compatibility
 * value (320x480). We take the SpringBoard frame — the same coordinate space in
 * which we synthesize touches, so host-side mapping lines up.
 * Computed once and cached (the frame query goes through accessibility).
 */
- (CGSize)screenSize
{
  static CGSize cache = {0, 0};
  if (cache.width > 0) { return cache; }
  @try {
    XCUIApplication *sb =
        [[XCUIApplication alloc] initWithBundleIdentifier:@"com.apple.springboard"];
    CGRect f = sb.frame;
    if (f.size.width > 0 && f.size.height > 0) { cache = f.size; return cache; }
  } @catch (__unused NSException *e) {}
  cache = [UIScreen mainScreen].bounds.size;  // fallback
  return cache;
}

- (void)replyInfoToClient:(int)fd
{
  CGSize size = [self screenSize];
  uint8_t out[3 + 9];
  out[0] = FBFastInputInfo;
  out[1] = 0; out[2] = 9;  // len = 9

  // width, height as float BE
  float w = (float)size.width, h = (float)size.height;
  uint32_t wu, hu;
  memcpy(&wu, &w, 4); memcpy(&hu, &h, 4);
  out[3] = (wu >> 24) & 0xff; out[4] = (wu >> 16) & 0xff; out[5] = (wu >> 8) & 0xff; out[6] = wu & 0xff;
  out[7] = (hu >> 24) & 0xff; out[8] = (hu >> 16) & 0xff; out[9] = (hu >> 8) & 0xff; out[10] = hu & 0xff;
  out[11] = (uint8_t)[self interfaceOrientation];

  send(fd, out, sizeof(out), 0);
}

@end
