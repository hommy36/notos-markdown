import { ListTodo, ShieldAlert } from 'lucide-react';
import type { PermissionDecision, PermissionRequest } from '../../types/ai';
import { Button } from '../common/Button';
import { MessageText } from './MessageText';

function actionLabel(action: string): string {
  const a = (action || '').toLowerCase();
  if (a.includes('bash') || a.includes('command') || a.includes('exec') || a.includes('shell')) {
    return '执行命令';
  }
  if (a.includes('edit') || a.includes('write') || a.includes('patch') || a.includes('create')) {
    return '修改文件';
  }
  if (a.includes('read') || a.includes('view')) return '读取文件';
  if (a.includes('web') || a.includes('fetch') || a.includes('search')) return '访问网络';
  return action || '操作';
}

export function PermissionCard({
  request,
  onDecision,
}: {
  request: PermissionRequest;
  onDecision: (request: PermissionRequest, decision: PermissionDecision) => void;
}) {
  const isPlan = request.kind === 'plan';
  if (isPlan) {
    const body = request.plan?.trim() || request.message?.trim() || '（计划内容为空）';
    return (
      <div className="notos-ai-card is-plan">
        <div className="notos-ai-card-head">
          <ListTodo size={14} />
          <span>计划预览</span>
        </div>
        <div className="notos-ai-plan-body">
          <MessageText text={body} />
        </div>
        <div className="notos-ai-card-actions">
          <Button variant="primary" onClick={() => onDecision(request, 'once')}>
            批准并执行
          </Button>
          <Button onClick={() => onDecision(request, 'revise')}>继续修改</Button>
          <Button variant="ghost" onClick={() => onDecision(request, 'reject')}>
            拒绝
          </Button>
        </div>
        <div className="notos-ai-card-hint">批准后切回可写模式继续执行计划</div>
      </div>
    );
  }

  return (
    <div className="notos-ai-card is-permission">
      <div className="notos-ai-card-head is-warning">
        <ShieldAlert size={14} />
        <span>请求权限 · {actionLabel(request.action)}</span>
      </div>
      {request.message ? <div className="notos-ai-perm-message">{request.message}</div> : null}
      {request.resources.length > 0 ? (
        <div className="notos-ai-perm-resources">
          {request.resources.map((res, index) => (
            <code key={index} title={res}>
              {res}
            </code>
          ))}
        </div>
      ) : null}
      <div className="notos-ai-card-actions">
        <Button variant="primary" onClick={() => onDecision(request, 'once')}>
          允许一次
        </Button>
        <Button onClick={() => onDecision(request, 'always')}>始终允许</Button>
        <Button variant="ghost" onClick={() => onDecision(request, 'reject')}>
          拒绝
        </Button>
      </div>
    </div>
  );
}
