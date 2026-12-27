import { containsKeyword } from './text-match.js';

export function taskPositions(task) {
    // Nhiệm vụ chỉ thủ công (manualOnly): tách khỏi điều phối chu kỳ/đạo diễn, chỉ giữ kích hoạt thủ công /ruby task= và quét từ khóa
    if (task?.manualOnly) return [];
    if (Array.isArray(task?.cyclePositions) && task.cyclePositions.length > 0) {
        return task.cyclePositions.filter((n) => Number.isFinite(n) && n > 0);
    }
    const pos = task?.cyclePosition || task?.triggerFloor || 0;
    return pos > 0 ? [pos] : [];
}

export function startupPositions(startupTask) {
    if (Array.isArray(startupTask?.cyclePositions) && startupTask.cyclePositions.length > 0) {
        return startupTask.cyclePositions;
    }
    if (Array.isArray(startupTask?.triggerFloors) && startupTask.triggerFloors.length > 0) {
        return startupTask.triggerFloors;
    }
    return [1];
}

export function cycleLength(startupTask, tasks) {
    let max = 0;
    if (startupTask?.enabled) {
        for (const pos of startupPositions(startupTask)) {
            if (pos > max) max = pos;
        }
    }
    for (const task of tasks || []) {
        if (!task?.enabled) continue;
        for (const pos of taskPositions(task)) {
            if (pos > max) max = pos;
        }
    }
    return max;
}

export function positionFor(aiReplyCount, len) {
    if (!len || len <= 0 || aiReplyCount <= 0) return 0;
    return ((aiReplyCount - 1) % len) + 1;
}

/**
 * Đã gỡ bộ lọc nhân vật cấp nhiệm vụ: phép so sánh này đối chiếu với "tên thẻ nhân vật đang mở", dễ gây hiểu nhầm là tra cứu chính văn,
 * đồng thời hoàn toàn không cần thiết trong tình huống nhiều thẻ — bản thân cấu hình đã gắn theo thẻ nhân vật, nhiệm vụ trong thẻ tự nhiên chỉ có hiệu lực trên thẻ đó.
 * Giữ lại hàm luôn trả về true làm giữ chỗ để tương thích bên gọi; trường characters từ mẫu cũ sẽ bị âm thầm loại bỏ khi đọc.
 */
export function taskMatchesCharacter() {
    return true;
}

export function collectTasksAtPosition(startupTask, tasks, position, identity) {
    const result = [];
    if (!position || position <= 0) return result;

    if (startupTask?.enabled && taskMatchesCharacter(startupTask, identity)) {
        if (startupPositions(startupTask).includes(position)) {
            result.push({
                type: 'startup',
                config: startupTask,
                displayName: startupTask.displayName || 'Phân tích mở đầu',
                triggeredAt: position,
                source: 'auto',
            });
        }
    }

    for (const task of tasks || []) {
        if (!task?.enabled) continue;
        if (!taskMatchesCharacter(task, identity)) continue;
        if (taskPositions(task).includes(position)) {
            result.push({
                type: `task_${task.id}`,
                config: task,
                displayName: task.displayName || `Tác vụ #${task.id}`,
                triggeredAt: position,
                source: 'auto',
            });
        }
    }
    return result;
}

export function allEnabledTasks(startupTask, tasks, identity) {
    const list = [];
    if (startupTask?.enabled && taskMatchesCharacter(startupTask, identity)) {
        list.push({ type: 'startup', config: startupTask, displayName: startupTask.displayName || 'Phân tích mở đầu' });
    }
    for (const task of tasks || []) {
        if (!task?.enabled) continue;
        if (!taskMatchesCharacter(task, identity)) continue;
        list.push({ type: `task_${task.id}`, config: task, displayName: task.displayName || `Tác vụ #${task.id}` });
    }
    return list;
}

export function nextTaskPosition(current, startupTask, tasks, identity) {
    const positions = new Set();
    if (startupTask?.enabled && taskMatchesCharacter(startupTask, identity)) {
        startupPositions(startupTask).forEach((p) => positions.add(p));
    }
    for (const task of tasks || []) {
        if (!task?.enabled || !taskMatchesCharacter(task, identity)) continue;
        taskPositions(task).forEach((p) => positions.add(p));
    }
    const sorted = [...positions].sort((a, b) => a - b);
    for (const pos of sorted) {
        if (pos > current) return pos;
    }
    return sorted.length > 0 ? `${sorted[0]} (chu kỳ sau)` : 'Không';
}

export function shouldRunByKeywordScan(taskConfig, scanText) {
    if (!taskConfig?.keywordScanEnabled) return { run: true, keywords: [], matched: [] };
    const keywords = Array.isArray(taskConfig.keywordScanKeywords)
        ? taskConfig.keywordScanKeywords.map((k) => String(k || '').trim()).filter(Boolean)
        : [];
    if (keywords.length === 0) return { run: true, keywords, matched: [] };
    const matched = keywords.filter((keyword) => containsKeyword(scanText, keyword, { ignoreCase: true }));
    return { run: matched.length > 0, keywords, matched };
}
