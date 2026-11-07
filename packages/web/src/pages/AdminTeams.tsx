import { notifyError } from '../lib/notices.js';
import { useState, useEffect } from 'react';
import ConfirmDialog from '../components/ui/ConfirmDialog.js';
import { teamApi } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';

export default function AdminTeams() {
  const t = useT();
  const [teams, setTeams] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  /** Team awaiting delete confirmation (null = dialog closed). */
  const [teamToRemove, setTeamToRemove] = useState<string | null>(null);

  useEffect(() => { loadTeams(); }, []);

  async function loadTeams() {
    try {
      const data = await teamApi.list();
      setTeams(data.teams);
    } catch { console.error('Failed to load teams'); }
    finally { setLoading(false); }
  }

  async function createTeam(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      await teamApi.create(name, desc || undefined);
      setName('');
      setDesc('');
      await loadTeams();
    } catch (err) { notifyError(t('admin.createTeamFailed'), err); }
  }

  function deleteTeam(id: string) {
    setTeamToRemove(id);
  }
  async function doDeleteTeam() {
    const id = teamToRemove;
    if (!id) return;
    setTeamToRemove(null);
    try {
      await teamApi.delete(id);
      await loadTeams();
    } catch (err) { notifyError(t('admin.deleteTeamFailed'), err); }
  }

  async function saveEdit() {
    if (!editing) return;
    try {
      await teamApi.update(editing, { name: editName, description: editDesc });
      setEditing(null);
      await loadTeams();
    } catch (err) { notifyError(t('admin.updateTeamFailed'), err); }
  }

  function startEdit(team: any) {
    setEditing(team.id);
    setEditName(team.name);
    setEditDesc(team.description || '');
  }

  if (loading) return <p className="text-content-muted">{t('common.loading')}</p>;

  return (
    <div>
      <ConfirmDialog
        open={teamToRemove != null}
        title={t('admin.delete')}
        confirmLabel={t('admin.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doDeleteTeam}
        onCancel={() => setTeamToRemove(null)}
      >
        {t('admin.confirmDeleteTeam')}
      </ConfirmDialog>
      <h1 className="text-2xl font-bold text-content mb-6">{t('admin.teamsTitle')}</h1>

      {/* Create form */}
      <form onSubmit={createTeam} className="flex gap-2 mb-6">
        <input type="text" value={name} onChange={(e) => setName(e.target.value)}
          placeholder={t('admin.teamNamePlaceholder')} className="px-3 py-1.5 border border-border-strong rounded-lg text-sm w-48 focus:outline-none focus:ring-2 focus:ring-brand-red" />
        <input type="text" value={desc} onChange={(e) => setDesc(e.target.value)}
          placeholder={`${t('admin.descriptionPlaceholder')} (${t('common.optional')})`} className="px-3 py-1.5 border border-border-strong rounded-lg text-sm flex-1 focus:outline-none focus:ring-2 focus:ring-brand-red" />
        <button type="submit" disabled={!name.trim()}
          className="bg-brand-navy text-white px-4 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50">
          {t('admin.createTeam')}
        </button>
      </form>

      {/* Table */}
      {teams.length === 0 ? (
        <p className="text-content-muted text-sm">{t('admin.noTeams')}</p>
      ) : (
        <div className="bg-surface rounded-xl shadow-sm border border-border-subtle overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-surface-raised border-b border-border-subtle">
              <tr>
                <th className="text-left px-4 py-3 font-medium text-content-muted">{t('admin.colName')}</th>
                <th className="text-left px-4 py-3 font-medium text-content-muted">{t('admin.colDescription')}</th>
                <th className="text-left px-4 py-3 font-medium text-content-muted w-24">{t('admin.colMembers')}</th>
                <th className="text-left px-4 py-3 font-medium text-content-muted w-32">{t('admin.colActions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {teams.map((team) => (
                <tr key={team.id} className="hover:bg-surface-raised">
                  <td className="px-4 py-3">
                    {editing === team.id ? (
                      <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)}
                        className="px-2 py-1 border border-border-strong rounded text-sm w-full" />
                    ) : (
                      <span className="font-medium text-content">{team.name}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-content-muted">
                    {editing === team.id ? (
                      <input type="text" value={editDesc} onChange={(e) => setEditDesc(e.target.value)}
                        className="px-2 py-1 border border-border-strong rounded text-sm w-full" />
                    ) : (
                      team.description || <span className="text-content-faint">-</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-content-muted">{team.memberCount}</td>
                  <td className="px-4 py-3 space-x-2">
                    {editing === team.id ? (
                      <>
                        <RowAction onClick={saveEdit}>{t('common.save')}</RowAction>
                        <RowAction onClick={() => setEditing(null)}>{t('common.cancel')}</RowAction>
                      </>
                    ) : (
                      <>
                        <RowAction onClick={() => startEdit(team)}>{t('common.edit')}</RowAction>
                        <RowAction tone="danger" onClick={() => deleteTeam(team.id)}>
                          {t('common.delete')}
                        </RowAction>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
