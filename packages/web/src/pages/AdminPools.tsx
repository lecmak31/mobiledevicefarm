import { notifyError } from '../lib/notices.js';
import { useState, useEffect } from 'react';
import ConfirmDialog from '../components/ui/ConfirmDialog.js';
import { poolApi, teamApi, deviceApi } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';

export default function AdminPools() {
  const t = useT();
  const [pools, setPools] = useState<any[]>([]);
  const [teams, setTeams] = useState<any[]>([]);
  const [devices, setDevices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [teamId, setTeamId] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [assignSerial, setAssignSerial] = useState('');
  /** Pool awaiting delete confirmation (null = dialog closed). */
  const [poolToRemove, setPoolToRemove] = useState<string | null>(null);

  useEffect(() => { loadAll(); }, []);

  async function loadAll() {
    try {
      const [poolData, teamData, deviceData] = await Promise.all([
        poolApi.list(),
        teamApi.list().catch(() => ({ teams: [] })),
        deviceApi.list(),
      ]);
      setPools(poolData.pools);
      setTeams(teamData.teams);
      setDevices(deviceData.devices);
    } catch { console.error('Failed to load'); }
    finally { setLoading(false); }
  }

  async function createPool(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      await poolApi.create(name, desc || undefined, teamId || null);
      setName('');
      setDesc('');
      setTeamId('');
      await loadAll();
    } catch (err) { notifyError(t('admin.createPoolFailed'), err); }
  }

  function deletePool(id: string) {
    setPoolToRemove(id);
  }
  async function doDeletePool() {
    const id = poolToRemove;
    if (!id) return;
    setPoolToRemove(null);
    try {
      await poolApi.delete(id);
      await loadAll();
    } catch (err) { notifyError(t('admin.deletePoolFailed'), err); }
  }

  async function assignDevice(poolId: string) {
    if (!assignSerial) return;
    try {
      await poolApi.addDevice(poolId, assignSerial);
      setAssignSerial('');
      await loadAll();
    } catch (err) { notifyError(t('admin.assignDeviceFailed'), err); }
  }

  async function removeDevice(poolId: string, serial: string) {
    try {
      await poolApi.removeDevice(poolId, serial);
      await loadAll();
    } catch (err) { notifyError(t('admin.removeDeviceFailed'), err); }
  }

  function getPoolDevices(poolId: string) {
    return devices.filter((d: any) => d.poolId === poolId);
  }

  async function changeTeam(poolId: string, newTeamId: string) {
    try {
      await poolApi.update(poolId, { teamId: newTeamId || null });
      await loadAll();
    } catch (err) { notifyError(t('admin.changeTeamFailed'), err); }
  }

  /**
   * Devices that can be added to this pool.
   *
   * The list used to show only phones with no pool, so a phone in the shared pool
   * couldn't be moved to a team pool — the most common task when setting up a new
   * team. A phone is in exactly one pool anyway, so adding it here means moving it;
   * we note where it comes from next to it.
   */
  function getAssignableDevices(poolId: string) {
    return devices.filter((d: any) => d.poolId !== poolId);
  }

  function poolNameOf(poolId: string | null) {
    if (!poolId) return t('admin.unassignedShort');
    return pools.find((p: any) => p.id === poolId)?.name ?? t('admin.unassignedShort');
  }

  if (loading) return <p className="text-content-muted">{t('common.loading')}</p>;

  return (
    <div>
      <ConfirmDialog
        open={poolToRemove != null}
        title={t('admin.delete')}
        confirmLabel={t('admin.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doDeletePool}
        onCancel={() => setPoolToRemove(null)}
      >
        {t('admin.confirmDeletePool')}
      </ConfirmDialog>
      <h1 className="text-2xl font-bold text-content mb-6">{t('admin.poolsTitle')}</h1>

      {/* Create form */}
      <form onSubmit={createPool} className="flex gap-2 mb-6">
        <input type="text" value={name} onChange={(e) => setName(e.target.value)}
          placeholder={t('admin.poolNamePlaceholder')} className="px-3 py-1.5 border border-border-strong rounded-lg text-sm w-40 focus:outline-none focus:ring-2 focus:ring-brand-red" />
        <input type="text" value={desc} onChange={(e) => setDesc(e.target.value)}
          placeholder={t('admin.descriptionPlaceholder')} className="px-3 py-1.5 border border-border-strong rounded-lg text-sm flex-1 focus:outline-none focus:ring-2 focus:ring-brand-red" />
        <select value={teamId} onChange={(e) => setTeamId(e.target.value)}
          className="px-3 py-1.5 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-red">
          <option value="">{t('admin.noTeam')}</option>
          {teams.map((team: any) => (
            <option key={team.id} value={team.id}>{team.name}</option>
          ))}
        </select>
        <button type="submit" disabled={!name.trim()}
          className="bg-brand-navy text-white px-4 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50">
          {t('admin.createPool')}
        </button>
      </form>

      {pools.length === 0 ? (
        <p className="text-content-muted text-sm">{t('admin.noPools')}</p>
      ) : (
        <div className="space-y-3">
          {pools.map((pool) => {
            const poolDevices = getPoolDevices(pool.id);
            const isExpanded = expanded === pool.id;
            const teamName = teams.find((team: any) => team.id === pool.teamId)?.name;

            return (
              <div key={pool.id} className="bg-surface rounded-xl shadow-sm border border-border-subtle overflow-hidden">
                <div className="flex items-center justify-between px-4 py-3 cursor-pointer hover:bg-surface-raised"
                  onClick={() => setExpanded(isExpanded ? null : pool.id)}>
                  <div>
                    <span className="font-medium text-content">{pool.name}</span>
                    {pool.description && <span className="text-content-faint text-sm ml-2">{pool.description}</span>}
                    {teamName && <span className="ml-2 text-xs bg-accent-surface text-accent-content px-1.5 py-0.5 rounded">{teamName}</span>}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-content-muted">{t('admin.deviceCount', { count: poolDevices.length })}</span>
                    <RowAction
                      tone="danger"
                      onClick={(e) => { e.stopPropagation(); deletePool(pool.id); }}
                    >
                      {t('common.delete')}
                    </RowAction>
                    <span className="text-content-faint">{isExpanded ? '▲' : '▼'}</span>
                  </div>
                </div>

                {isExpanded && (
                  <div className="border-t border-border-subtle px-4 py-3">
                    {/* The team decides who sees the phones in this pool. */}
                    <label className="flex items-center gap-2 mb-3 text-xs text-content-muted">
                      {t('admin.poolTeam')}
                      <select
                        value={pool.teamId ?? ''}
                        onChange={(e) => changeTeam(pool.id, e.target.value)}
                        className="px-2 py-1 border border-border-strong rounded text-xs"
                      >
                        <option value="">{t('admin.noTeam')}</option>
                        {teams.map((team: any) => (
                          <option key={team.id} value={team.id}>{team.name}</option>
                        ))}
                      </select>
                      <span className="text-content-faint">
                        {pool.teamId ? t('admin.poolTeamHint') : t('admin.poolCommonHint')}
                      </span>
                    </label>

                    {/* Assign device */}
                    <div className="flex gap-2 mb-3">
                      <select value={assignSerial} onChange={(e) => setAssignSerial(e.target.value)}
                        className="flex-1 px-2 py-1 border border-border-strong rounded text-xs">
                        <option value="">{t('admin.selectDevice')}</option>
                        {getAssignableDevices(pool.id).map((d: any) => (
                          <option key={d.serial} value={d.serial}>
                            {d.metadata?.customName || d.model || d.serial} ({d.serial}) — {poolNameOf(d.poolId)}
                          </option>
                        ))}
                      </select>
                      <button onClick={() => assignDevice(pool.id)} disabled={!assignSerial}
                        className="bg-brand-navy text-white px-3 py-1 rounded text-xs font-medium disabled:opacity-50">
                        {t('common.add')}
                      </button>
                    </div>

                    {/* Device list */}
                    {poolDevices.length === 0 ? (
                      <p className="text-xs text-content-faint">{t('admin.noDevicesInPool')}</p>
                    ) : (
                      <div className="space-y-1">
                        {poolDevices.map((d: any) => (
                          <div key={d.serial} className="flex items-center justify-between text-xs bg-surface-raised rounded px-3 py-1.5">
                            <div>
                              <span className={`inline-block w-2 h-2 rounded-full mr-2 ${
                                d.status === 'online' ? 'bg-ok-content' : d.status === 'busy' ? 'bg-warn-content' : 'bg-border-strong'
                              }`} />
                              <span className="font-medium">{d.metadata?.customName || d.model || d.serial}</span>
                              <span className="text-content-faint ml-2">{d.serial}</span>
                            </div>
                            <button onClick={() => removeDevice(pool.id, d.serial)}
                              className="text-danger-content hover:text-danger-content">{t('common.remove')}</button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
