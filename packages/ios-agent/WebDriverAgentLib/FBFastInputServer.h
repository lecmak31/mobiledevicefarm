/**
 * Thin input channel for the farm — an addition to WebDriverAgent.
 *
 * A TCP server listening inside the XCTest process (the same one WDA runs in).
 * Accepts the binary protocol from `PROTOCOL.md` and synthesizes touch events
 * through the same private API as WDA (`XCPointerEventPath` +
 * `XCSynthesizedEventRecord` + `-[XCUIDevice eventSynthesizer]`), but without
 * the HTTP/JSON layer and without waiting for "quiescence".
 *
 * WDA (HTTP) stays for the cold path: launch, element tree, screenshot,
 * orientation. This server handles only the hot path: tap/swipe/drag/text.
 *
 * Startup: add one line to WDA's boot (see README), e.g. right after the HTTP
 * server starts:
 *
 *     [[FBFastInputServer sharedServer] startOnPort:8300 error:nil];
 */

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface FBFastInputServer : NSObject

@property (class, readonly) FBFastInputServer *sharedServer;

/** Starts listening on the given port. Safe to call again. */
- (BOOL)startOnPort:(uint16_t)port error:(NSError *_Nullable *_Nullable)error;

/** Stops the server and closes the sockets. */
- (void)stop;

@property (readonly, getter=isRunning) BOOL running;

@end

NS_ASSUME_NONNULL_END
