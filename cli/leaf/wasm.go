package leaf

import (
	"bytes"
	"compress/gzip"
	"context"
	_ "embed"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

//go:embed interleaf_wasm.wasm.gz
var embeddedWasmGz []byte

type wasmEngine struct {
	mu      sync.Mutex
	rt      wazero.Runtime
	mod     api.Module
	alloc   api.Function
	dealloc api.Function
	lastLen api.Function
	funcs   map[string]api.Function
}

var (
	engineOnce sync.Once
	engineInst *wasmEngine
	engineErr  error
)

func getWasmEngine() (*wasmEngine, error) {
	engineOnce.Do(func() {
		gr, err := gzip.NewReader(bytes.NewReader(embeddedWasmGz))
		if err != nil {
			engineErr = fmt.Errorf("decompress interleaf_wasm.wasm.gz: %w", err)
			return
		}
		wasmBytes, err := io.ReadAll(gr)
		_ = gr.Close()
		if err != nil {
			engineErr = fmt.Errorf("read interleaf_wasm.wasm: %w", err)
			return
		}

		ctx := context.Background()
		const wasmMemoryLimitPages uint32 = 8192 // 512 MiB linear-memory ceiling for untrusted inputs
		cfg := wazero.NewRuntimeConfig().WithMemoryLimitPages(wasmMemoryLimitPages)
		if cacheDir, err := os.UserCacheDir(); err == nil && cacheDir != "" {
			dir := filepath.Join(cacheDir, "interleaf", "wazero-v1")
			if cache, err := wazero.NewCompilationCacheWithDir(dir); err == nil {
				cfg = cfg.WithCompilationCache(cache)
			}
		}

		rt := wazero.NewRuntimeWithConfig(ctx, cfg)
		mod, err := rt.Instantiate(ctx, wasmBytes)
		if err != nil {
			_ = rt.Close(ctx)
			engineErr = fmt.Errorf("instantiate interleaf_wasm.wasm: %w", err)
			return
		}

		engineInst = &wasmEngine{
			rt:      rt,
			mod:     mod,
			alloc:   mod.ExportedFunction("alloc"),
			dealloc: mod.ExportedFunction("dealloc"),
			lastLen: mod.ExportedFunction("last_result_len"),
			funcs:   make(map[string]api.Function),
		}
	})
	return engineInst, engineErr
}

func callWasm(fnName, input string) (string, error) {
	eng, err := getWasmEngine()
	if err != nil {
		return "", err
	}
	eng.mu.Lock()
	defer eng.mu.Unlock()

	fn, ok := eng.funcs[fnName]
	if !ok {
		fn = eng.mod.ExportedFunction(fnName)
		if fn == nil {
			return "", fmt.Errorf("missing wasm export %q", fnName)
		}
		eng.funcs[fnName] = fn
	}

	ctx := context.Background()
	inBytes := []byte(input)
	var inPtr uint32
	if len(inBytes) > 0 {
		res, err := eng.alloc.Call(ctx, uint64(len(inBytes)))
		if err != nil {
			return "", fmt.Errorf("wasm alloc(%d): %w", len(inBytes), err)
		}
		inPtr = uint32(res[0])
		if !eng.mod.Memory().Write(inPtr, inBytes) {
			_, _ = eng.dealloc.Call(ctx, uint64(inPtr), uint64(len(inBytes)))
			return "", fmt.Errorf("wasm memory write out of range")
		}
	}

	outRes, err := fn.Call(ctx, uint64(inPtr), uint64(len(inBytes)))
	if len(inBytes) > 0 {
		_, _ = eng.dealloc.Call(ctx, uint64(inPtr), uint64(len(inBytes)))
	}
	if err != nil {
		return "", fmt.Errorf("wasm %s: %w", fnName, err)
	}

	outPtr := uint32(outRes[0])
	lenRes, err := eng.lastLen.Call(ctx)
	if err != nil {
		return "", fmt.Errorf("wasm last_result_len: %w", err)
	}
	outLen := uint32(lenRes[0])
	if outPtr == 0 || outLen == 0 {
		return "", nil
	}

	raw, ok := eng.mod.Memory().Read(outPtr, outLen)
	if !ok {
		_, _ = eng.dealloc.Call(ctx, uint64(outPtr), uint64(outLen))
		return "", fmt.Errorf("wasm memory read out of range")
	}
	out := string(raw)
	_, _ = eng.dealloc.Call(ctx, uint64(outPtr), uint64(outLen))
	return out, nil
}
