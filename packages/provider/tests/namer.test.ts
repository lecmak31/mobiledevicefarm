import { describe, it, expect } from 'vitest';
import { describeHitElement } from '../src/recording/namer.js';

/**
 * Naming the element under a touch.
 *
 * The XML has the shape of a real `uiautomator dump`: bounds in pixels of the
 * current orientation, attributes as from a phone. Screen size comes from the
 * tree, so a browser coordinate (0..1) lands where it should.
 */

const SCREEN = '[0,0][1080,2340]';

function screen(...nodes: string[]): string {
  return `<?xml version='1.0'?><hierarchy rotation="0"><node class="android.widget.FrameLayout" package="com.app" bounds="${SCREEN}">${nodes.join('')}</node></hierarchy>`;
}

describe('describeHitElement', () => {
  it('hits a button and describes it by id, text and class', () => {
    const xml = screen(
      `<node class="android.widget.Button" resource-id="com.app:id/login" text="Zaloguj" clickable="true" bounds="[100,1000][980,1200]"/>`
    );
    // button center: x≈0.5, y≈(1100/2340)≈0.47
    const el = describeHitElement(xml, 0.5, 0.47);
    expect(el).not.toBeNull();
    expect(el!.resourceId).toBe('com.app:id/login');
    expect(el!.text).toBe('Zaloguj');
    expect(el!.className).toBe('Button');
    expect(el!.name).toBe('Button (login)');
  });

  it('picks the smallest element containing the point', () => {
    const xml = screen(
      `<node class="android.widget.LinearLayout" resource-id="com.app:id/row" clickable="true" bounds="[0,1000][1080,1200]">` +
        `<node class="android.widget.TextView" resource-id="com.app:id/label" text="Pozycja" bounds="[40,1050][400,1150]"/>` +
        `</node>`
    );
    // point inside the label, not just the row
    const el = describeHitElement(xml, 0.2, 0.47);
    expect(el!.resourceId).toBe('com.app:id/label');
    expect(el!.text).toBe('Pozycja');
  });

  it('a bare unlabeled element takes its description from the clickable container', () => {
    const xml = screen(
      `<node class="android.widget.Button" resource-id="com.app:id/fab" content-desc="Dodaj" clickable="true" bounds="[900,2000][1040,2140]">` +
        `<node class="android.widget.ImageView" bounds="[930,2030][1010,2110]"/>` +
        `</node>`
    );
    // point in the ImageView (no id/text) → description from the parent button
    const el = describeHitElement(xml, 0.9, 0.88);
    expect(el!.resourceId).toBe('com.app:id/fab');
    expect(el!.description).toBe('Dodaj');
  });

  it('a touch on empty background (bare container) gives null - only the trace remains', () => {
    const xml = screen(
      `<node class="android.widget.Button" text="X" bounds="[100,100][200,200]"/>`
    );
    // (0.9, 0.9) misses the button and lands on the non-clickable FrameLayout background
    expect(describeHitElement(xml, 0.9, 0.9)).toBeNull();
  });

  it('an empty tree gives null, not an exception', () => {
    expect(describeHitElement('<hierarchy rotation="0"></hierarchy>', 0.5, 0.5)).toBeNull();
    expect(describeHitElement('', 0.5, 0.5)).toBeNull();
  });

  it('password field: marks password, carries no text, is a text field', () => {
    const xml = screen(
      `<node class="android.widget.EditText" resource-id="com.app:id/pin" password="true" text="••••" bounds="[100,1000][980,1200]"/>`
    );
    const el = describeHitElement(xml, 0.5, 0.47);
    expect(el!.password).toBe(true);
    expect(el!.textField).toBe(true);
    expect(el!.text).toBeUndefined();
  });

  it('plain text field: textField without the password flag', () => {
    const xml = screen(
      `<node class="android.widget.EditText" resource-id="com.app:id/email" bounds="[100,1000][980,1200]"/>`
    );
    const el = describeHitElement(xml, 0.5, 0.47);
    expect(el!.textField).toBe(true);
    expect(el!.password).toBeUndefined();
  });

  it('adds context: package, hint and normalized rect', () => {
    const xml = screen(
      `<node class="android.widget.EditText" package="com.example.notes" resource-id="com.app:id/email" ` +
        `hint="Adres e-mail" enabled="true" bounds="[108,234][972,468]"/>`
    );
    const el = describeHitElement(xml, 0.5, 0.15);
    expect(el!.package).toBe('com.example.notes');
    expect(el!.hint).toBe('Adres e-mail');
    // We add enabled only when false - here the control is active.
    expect(el!.enabled).toBeUndefined();
    // [108,234][972,468] on a 1080×2340 screen → 0.1 / 0.1 / 0.8 / 0.1.
    expect(el!.rect).toEqual({ x: 0.1, y: 0.1, w: 0.8, h: 0.1 });
  });

  it('a tap on a disabled control marks enabled: false', () => {
    const xml = screen(
      `<node class="android.widget.Button" resource-id="com.app:id/pay" text="Zapłać" ` +
        `clickable="true" enabled="false" bounds="[100,1000][980,1200]"/>`
    );
    const el = describeHitElement(xml, 0.5, 0.47);
    expect(el!.enabled).toBe(false);
  });
});
