import AdbKit from '@devicefarmer/adbkit';
const Adb: any = (AdbKit as any).default ?? AdbKit;

async function test() {
  console.log('Creating client...');
  const client = Adb.createClient({ host: '127.0.0.1', port: 5037 });

  console.log('Starting tracker...');
  const tracker = await client.trackDevices();

  tracker.on('add', (d: any) => console.log('ADD:', d));
  tracker.on('change', (d: any) => console.log('CHANGE:', d));
  tracker.on('remove', (d: any) => console.log('REMOVE:', d));

  setTimeout(() => process.exit(0), 3000);
}

test();
