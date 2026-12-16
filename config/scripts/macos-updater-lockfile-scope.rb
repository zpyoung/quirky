require 'yaml'

LOCK_SECTIONS = %w[packages snapshots].freeze
IMPORTER_EDGES = %w[dependencies devDependencies optionalDependencies configDependencies packageManagerDependencies].freeze
Scalar = Struct.new(:text, :plain)
OPTIONAL_LEAF = { 'optional' => Scalar.new('true', true) }.freeze

def lock_value(node)
  if !node.respond_to?(:tag) || node.tag || node.anchor
    raise ArgumentError, 'unsupported lockfile YAML'
  end
  case node
  when Psych::Nodes::Mapping
    node.children.each_slice(2).each_with_object({}) do |(key, value), entries|
      unless key.is_a?(Psych::Nodes::Scalar) && !key.tag && !key.anchor &&
             !%w[<< true false null ~].include?(key.value) && !entries.key?(key.value)
        raise ArgumentError, 'ambiguous lockfile mapping'
      end
      entries[key.value] = lock_value(value)
    end
  when Psych::Nodes::Sequence
    node.children.map { |entry| lock_value(entry) }
  when Psych::Nodes::Scalar
    # Keep plain scalars distinct from strings instead of applying Psych's YAML 1.1 coercions.
    Scalar.new(node.value, node.plain)
  else
    raise ArgumentError, 'unsupported lockfile YAML'
  end
end

def excludes_mac_arm64?(record)
  { 'os' => 'darwin', 'cpu' => 'arm64' }.any? do |field, current|
    values = record[field]
    next false unless values.is_a?(Array) && !values.empty?

    values.all? do |value|
      value.is_a?(Scalar) && value.text.match?(/\A[a-z][a-z0-9]*\z/) &&
        !%w[true false null].include?(value.text.downcase) && value.text != current
    end
  end
end

def package_ref(name, entry)
  version = entry.is_a?(Hash) ? entry.fetch('version') : entry
  raise ArgumentError, 'unknown dependency reference' unless version.is_a?(Scalar)

  version.text.start_with?('npm:') ? version.text.delete_prefix('npm:') : "#{name}@#{version.text}"
end

def without_foreign_optional_leaves(doc)
  unless doc.is_a?(Hash) && doc['lockfileVersion'] == Scalar.new('9.0', false) &&
         (LOCK_SECTIONS + ['importers']).all? { |key| doc[key].is_a?(Hash) }
    raise ArgumentError, 'unknown pnpm lockfile format'
  end
  packages, snapshots = doc.values_at(*LOCK_SECTIONS)
  ignored = packages.select do |key, record|
    snapshots[key] == OPTIONAL_LEAF && record['resolution']&.keys == ['integrity'] &&
      excludes_mac_arm64?(record)
  end
  snapshots.each_key do |key|
    base, suffix = key.split('(', 2)
    ignored.delete(base) if suffix
  end
  doc.fetch('importers').each_value do |importer|
    IMPORTER_EDGES.each do |section|
      importer.fetch(section, {}).each { |name, entry| ignored.delete(package_ref(name, entry)) }
    end
  end
  snapshots.each_value do |snapshot|
    snapshot.fetch('dependencies', {}).each { |name, entry| ignored.delete(package_ref(name, entry)) }
  end
  ignored.each_key do |key|
    packages.delete(key)
    snapshots.delete(key)
  end
  # Only optional edges to unavailable leaf packages may differ. Keep all importer and install policy data.
  snapshots.each_value do |snapshot|
    edges = snapshot['optionalDependencies']
    next unless edges

    edges.reject! { |name, entry| ignored.key?(package_ref(name, entry)) }
    snapshot.delete('optionalDependencies') if edges.empty?
  end
  doc
end

begin
  before, after = ARGV.map do |path|
    docs = Psych.parse_stream(File.read(path)).children
    raise ArgumentError, 'missing pnpm lockfile documents' if docs.empty?

    docs.map do |doc|
      unless doc.version.empty? && doc.tag_directives.empty?
        raise ArgumentError, 'unsupported lockfile YAML directives'
      end

      without_foreign_optional_leaves(lock_value(doc.root))
    end
  end
  exit(before == after ? 0 : 1)
rescue ArgumentError, KeyError, Psych::Exception, SystemCallError, TypeError, NoMethodError => e
  warn "Cannot narrow macOS updater lockfile coverage: #{e.message}"
  exit 1
end
