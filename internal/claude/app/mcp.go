package app

import (
	"context"
	"fmt"

	"github.com/sizzlei/argusDesk/internal/claude/gate"
	"github.com/sizzlei/argusDesk/internal/claude/mcpreg"
	"github.com/sizzlei/argusDesk/internal/claude/roles"
	"github.com/sizzlei/argusDesk/internal/claude/runtime/claudecode"
	"github.com/sizzlei/argusDesk/internal/claude/team"
)

// MCPServers lists registered MCP servers.
func (c *Controller) MCPServers(ctx context.Context) ([]mcpreg.Server, error) { return c.mcp.List(ctx) }

// SaveMCPServer stores a server; secrets are new values by name ("" keeps).
func (c *Controller) SaveMCPServer(ctx context.Context, s mcpreg.Server, secrets map[string]string) (mcpreg.Server, error) {
	return c.mcp.Save(ctx, s, secrets)
}

// DeleteMCPServer removes a server definition.
func (c *Controller) DeleteMCPServer(ctx context.Context, id string) error {
	return c.mcp.Delete(ctx, id)
}

// TestMCPServer connects to a server and records its tools.
func (c *Controller) TestMCPServer(ctx context.Context, id string) (mcpreg.Server, error) {
	return c.mcp.Test(ctx, id)
}

// LoginMCPServer signs in to an OAuth server in the browser (Claude Code
// keeps the login) and reports how it stands then.
func (c *Controller) LoginMCPServer(ctx context.Context, id string) (mcpreg.Server, error) {
	return c.mcp.Login(ctx, id)
}

// attachMCP gives each member the MCP servers its role uses: the config
// entry, the secret environment, and the approval policy from the tools'
// annotations. members[i] belongs to tpl.Roles[i] (roles.Members order).
func (c *Controller) attachMCP(ctx context.Context, tpl roles.Template, members []team.Member) error {
	for i, r := range tpl.Roles {
		m := &members[i]
		for id, mode := range r.MCP {
			if mode == roles.ModeDeny {
				continue
			}
			srv, err := c.mcp.Get(ctx, id)
			if err != nil {
				return fmt.Errorf("%s 역할에 배정된 MCP 서버 %q가 등록되어 있지 않습니다. 설정 > MCP와 스킬을 확인하세요", r.Name, id)
			}
			env, err := c.mcp.AgentEnv(srv)
			if err != nil {
				return err
			}
			if m.MCPServers == nil {
				m.MCPServers = map[string]claudecode.MCPServer{}
			}
			m.MCPServers[id] = srv.Config()
			m.Env = append(m.Env, env...)
			if m.Policy == nil {
				p := gate.DefaultPolicy()
				m.Policy = &p
			}
			if m.Policy.Known == nil {
				m.Policy.Known = map[string]gate.Risk{}
			}
			if m.Policy.Allow == nil {
				m.Policy.Allow = map[string]bool{}
			}
			for _, t := range srv.Tools {
				name := srv.ToolName(t.Name)
				m.Policy.Known[name] = t.Risk
				if mode == roles.ModeAllow && t.Risk != gate.RiskHigh {
					m.Policy.Allow[name] = true
				}
			}
		}
	}
	return nil
}
