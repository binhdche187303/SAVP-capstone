-- Xóa mọi cuộc họp tạo bằng tao.sql, kèm điểm danh, link live và lượt quét của chúng. Không đụng cuộc họp thật.
\set ON_ERROR_STOP on
DELETE FROM meetings WHERE meeting_code LIKE 'HOPTHU-%' AND title LIKE '[THỬ]%' AND external_source IS NULL
RETURNING title AS "Đã xóa";
