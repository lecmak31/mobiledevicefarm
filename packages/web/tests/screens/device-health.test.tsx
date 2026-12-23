import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderScreen } from '../helpers/render.js';
import DeviceHealth from '../../src/components/device/DeviceHealth.js';

/**
 * Device health in a list row.
 *
 * The component gets data straight from the API, and it's sometimes incomplete: a
 * phone that hasn't reported its health yet has no such fields at all. An exception
 * in render tears down the whole tree, so a missing number wiped the entire device
 * list — not a single row.
 */
describe('Device health', () => {
  it('shows level and temperature', () => {
    renderScreen(
      <DeviceHealth
        batteryLevel={80}
        batteryPowered={false}
        batteryTemperature={31.4}
        storageUsedPercent={50}
      />
    );

    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getByText('31°')).toBeInTheDocument();
  });

  it('tolerates missing fields, not just empty values', () => {
    // This is the bug: the code checked only `null`, but a response without the
    // field gives `undefined`.
    const { container } = renderScreen(
      <DeviceHealth batteryLevel={55} batteryPowered={null} />
    );

    expect(screen.getByText('55%')).toBeInTheDocument();
    expect(container.textContent).not.toContain('undefined');
  });

  it('shows a dash when there is no reading at all', () => {
    // A dash instead of "0%" — zero is a reading, and here there's no reading at all.
    renderScreen(<DeviceHealth />);
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('highlights a hot phone', () => {
    // A temperature above the threshold signals that performance-test results will
    // be incomparable — it must stand out.
    renderScreen(
      <DeviceHealth batteryLevel={50} batteryPowered={false} batteryTemperature={46} />
    );
    expect(screen.getByText('46°').className).toContain('text-danger-content');
  });

  it('does not alarm about a low level while charging', () => {
    const { rerender } = renderScreen(
      <DeviceHealth batteryLevel={8} batteryPowered={false} />
    );
    expect(screen.getByText('8%').className).toContain('text-danger-content');

    rerender(<DeviceHealth batteryLevel={8} batteryPowered={true} />);
    expect(screen.getByText(/8%/).className).toContain('text-ok-content');
  });
});
